//! COM plumbing: an IThumbnailProvider that Explorer loads (in its isolated thumbnail
//! process) for the registered file types, plus self-registration under HKEY_CURRENT_USER.
//!
//! STEP and IGES previews come from the desktop app (see cad.rs). Its installer
//! (electron/build/installer.nsh) says where it is: the `App` and `CadMesh` values of
//! HKCU\Software\com.mohammadadib.viewer3d. For tests, VIEWER3D_THUMBS_APP and
//! VIEWER3D_THUMBS_CADMESH take their place.

use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use windows::core::{implement, Interface, Ref, BOOL, GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_POINTER, E_UNEXPECTED, ERROR_SUCCESS, HANDLE, HMODULE, S_FALSE, S_OK, WAIT_ABANDONED, WAIT_OBJECT_0};
use windows::Win32::Graphics::Gdi::{CreateDIBSection, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP};
use windows::Win32::System::Com::{CoTaskMemFree, IClassFactory, IClassFactory_Impl, IStream, STATFLAG_DEFAULT, STATSTG};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::System::Registry::{RegDeleteTreeW, RegGetValueW, RegSetKeyValueW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};
use windows::Win32::System::SystemServices::DLL_PROCESS_ATTACH;
use windows::Win32::System::Threading::{CreateSemaphoreW, ReleaseSemaphore, WaitForSingleObject};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithStream, IInitializeWithStream_Impl};
use windows::Win32::UI::Shell::{IThumbnailProvider, IThumbnailProvider_Impl, SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST, WTSAT_ARGB, WTS_ALPHATYPE};

/// {F09B83AC-6BC6-4E86-933B-56163A7ED9FC}
pub const CLSID_PROVIDER: GUID = GUID::from_u128(0xf09b83ac_6bc6_4e86_933b_56163a7ed9fc);
const CLSID_STR: &str = "{F09B83AC-6BC6-4E86-933B-56163A7ED9FC}";
const THUMBNAIL_HANDLER: &str = "{e357fccd-a995-4576-b01f-234630154e96}"; // IThumbnailProvider
const NAME: &str = "3D Viewer Thumbnails";
/// Files larger than this are left with their normal icon.
const MAX_BYTES: u64 = 512 << 20;
/// Where the desktop app's installer says the app is.
const APP_KEY: &str = "Software\\com.mohammadadib.viewer3d";
/// STEP / IGES previews drawn at once, across Explorer's thumbnail processes: each runs OpenCascade.
const CAD_AT_ONCE: i32 = 2;
const CAD_TIMEOUT: Duration = Duration::from_secs(60);

static MODULE: AtomicIsize = AtomicIsize::new(0);

#[no_mangle]
extern "system" fn DllMain(hinst: HMODULE, reason: u32, _: *mut c_void) -> BOOL {
    if reason == DLL_PROCESS_ATTACH {
        MODULE.store(hinst.0 as isize, Ordering::Relaxed);
    }
    true.into()
}

// ------------------------------------------------------------------ provider
#[implement(IThumbnailProvider, IInitializeWithStream)]
struct Provider {
    file: Mutex<Option<(Vec<u8>, Option<String>)>>,
}

impl IInitializeWithStream_Impl for Provider_Impl {
    fn Initialize(&self, pstream: Ref<IStream>, _grfmode: u32) -> windows::core::Result<()> {
        let stream = pstream.ok()?;
        let mut slot = self.file.lock().map_err(|_| E_UNEXPECTED)?;
        if slot.is_some() {
            return Err(E_UNEXPECTED.into()); // already initialised
        }
        let mut st = STATSTG::default();
        let (mut name, mut size) = (None, 0u64);
        if unsafe { stream.Stat(&mut st, STATFLAG_DEFAULT) }.is_ok() {
            size = st.cbSize;
            if !st.pwcsName.is_null() {
                name = unsafe { st.pwcsName.to_string() }.ok();
                unsafe { CoTaskMemFree(Some(st.pwcsName.0 as *const c_void)) };
            }
        }
        if size > MAX_BYTES {
            return Err(E_FAIL.into());
        }
        let mut data = Vec::with_capacity(size as usize);
        let mut chunk = vec![0u8; 1 << 20];
        loop {
            let mut read = 0u32;
            let hr = unsafe { stream.Read(chunk.as_mut_ptr() as *mut c_void, chunk.len() as u32, Some(&mut read)) };
            if hr.is_err() {
                return Err(hr.into());
            }
            if read == 0 {
                break;
            }
            data.extend_from_slice(&chunk[..read as usize]);
            if data.len() as u64 > MAX_BYTES {
                return Err(E_FAIL.into());
            }
        }
        *slot = Some((data, name));
        Ok(())
    }
}

impl IThumbnailProvider_Impl for Provider_Impl {
    fn GetThumbnail(&self, cx: u32, phbmp: *mut HBITMAP, pdwalpha: *mut WTS_ALPHATYPE) -> windows::core::Result<()> {
        if phbmp.is_null() || pdwalpha.is_null() {
            return Err(E_POINTER.into());
        }
        let (data, name) = self.file.lock().map_err(|_| E_UNEXPECTED)?.take().ok_or(E_UNEXPECTED)?;
        // never let a bad file take down Explorer's thumbnail process
        let img = match crate::cad::kind_of(name.as_deref(), &data) {
            Some(kind) => {
                let (app, script) = cad_app().ok_or(E_FAIL)?;
                let _turn = Turn::take();
                std::panic::catch_unwind(|| crate::cad::thumbnail(&app, &script, kind, &data, cx.clamp(16, 1024), CAD_TIMEOUT))
            }
            None => std::panic::catch_unwind(|| crate::thumbnail(&data, name.as_deref(), cx)),
        }
        .ok()
        .flatten()
        .ok_or(E_FAIL)?;
        unsafe {
            *phbmp = to_hbitmap(&img)?;
            *pdwalpha = WTSAT_ARGB;
        }
        Ok(())
    }
}

/// The desktop app and its cadmesh.cjs, if it's installed.
fn cad_app() -> Option<(PathBuf, PathBuf)> {
    let get = |env: &str, name: &str| std::env::var_os(env).map(PathBuf::from).or_else(|| reg_str(HKEY_CURRENT_USER, APP_KEY, Some(name)).map(PathBuf::from));
    let app = get("VIEWER3D_THUMBS_APP", "App")?;
    let script = get("VIEWER3D_THUMBS_CADMESH", "CadMesh")?;
    (app.is_file() && script.is_file()).then_some((app, script))
}

/// A place among the CAD_AT_ONCE previews drawn at once (a semaphore shared by Explorer's thumbnail
/// processes), held until dropped; drawing goes ahead without one after a while.
struct Turn(Option<HANDLE>);

impl Turn {
    fn take() -> Self {
        let name = wide("Local\\3DViewer-Thumbnails-CAD");
        let Ok(h) = (unsafe { CreateSemaphoreW(None, CAD_AT_ONCE, CAD_AT_ONCE, PCWSTR(name.as_ptr())) }) else { return Turn(None) };
        let w = unsafe { WaitForSingleObject(h, CAD_TIMEOUT.as_millis() as u32) };
        if w == WAIT_OBJECT_0 || w == WAIT_ABANDONED {
            Turn(Some(h))
        } else {
            unsafe { let _ = CloseHandle(h); }
            Turn(None)
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(h) = self.0 {
            unsafe {
                let _ = ReleaseSemaphore(h, 1, None);
                let _ = CloseHandle(h);
            }
        }
    }
}

fn to_hbitmap(img: &crate::Image) -> windows::core::Result<HBITMAP> {
    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: img.w as i32,
            biHeight: -(img.h as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let hbmp = unsafe { CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)? };
    if bits.is_null() {
        return Err(E_FAIL.into());
    }
    unsafe { std::ptr::copy_nonoverlapping(img.bgra.as_ptr(), bits as *mut u8, img.bgra.len()) };
    Ok(hbmp)
}

// ------------------------------------------------------------------ class factory
#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<windows::core::IUnknown>, riid: *const GUID, ppv: *mut *mut c_void) -> windows::core::Result<()> {
        if ppv.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *ppv = std::ptr::null_mut() };
        if !outer.is_null() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let unk: windows::core::IUnknown = Provider { file: Mutex::new(None) }.into();
        unsafe { unk.query(riid, ppv) }.ok()
    }

    fn LockServer(&self, _lock: BOOL) -> windows::core::Result<()> {
        Ok(())
    }
}

#[no_mangle]
extern "system" fn DllGetClassObject(rclsid: *const GUID, riid: *const GUID, ppv: *mut *mut c_void) -> HRESULT {
    if ppv.is_null() || rclsid.is_null() {
        return E_POINTER;
    }
    unsafe { *ppv = std::ptr::null_mut() };
    if unsafe { *rclsid } != CLSID_PROVIDER {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = Factory.into();
    unsafe { factory.query(riid, ppv) }
}

#[no_mangle]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE // tiny DLL; stay loaded for the life of the thumbnail process
}

// ------------------------------------------------------------------ registration (per user)
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn set(key: &str, name: Option<&str>, value: &str) -> windows::core::Result<()> {
    let (k, v) = (wide(key), wide(value));
    let n = name.map(wide);
    let err = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            n.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr())),
            REG_SZ.0,
            Some(v.as_ptr() as *const c_void),
            (v.len() * 2) as u32,
        )
    };
    if err == ERROR_SUCCESS { Ok(()) } else { Err(err.to_hresult().into()) }
}

fn get(key: &str) -> Option<String> {
    reg_str(HKEY_CURRENT_USER, key, None)
}

/// A string value (`None`: the key's default value).
fn reg_str(root: HKEY, key: &str, name: Option<&str>) -> Option<String> {
    let k = wide(key);
    let n = name.map(wide);
    let mut buf = vec![0u16; 4096];
    let mut len = (buf.len() * 2) as u32;
    let err = unsafe {
        RegGetValueW(root, PCWSTR(k.as_ptr()), n.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr())), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut c_void), Some(&mut len))
    };
    (err == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]))
}

fn delete_tree(key: &str) {
    let k = wide(key);
    unsafe { let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr())); }
    // RegDeleteTreeW leaves the (now empty) key itself; remove it too
    unsafe { let _ = windows::Win32::System::Registry::RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr())); }
}

fn module_path() -> Option<String> {
    let mut buf = vec![0u16; 32768];
    let h = HMODULE(MODULE.load(Ordering::Relaxed) as *mut c_void);
    let n = unsafe { GetModuleFileNameW(Some(h), &mut buf) } as usize;
    (n > 0 && n < buf.len()).then(|| String::from_utf16_lossy(&buf[..n]))
}

fn register() -> windows::core::Result<()> {
    let path = module_path().ok_or(E_FAIL)?;
    let clsid = format!("Software\\Classes\\CLSID\\{CLSID_STR}");
    set(&clsid, None, NAME)?;
    set(&format!("{clsid}\\InprocServer32"), None, &path)?;
    set(&format!("{clsid}\\InprocServer32"), Some("ThreadingModel"), "Apartment")?;
    for ext in crate::EXTENSIONS {
        set(&format!("Software\\Classes\\{ext}\\ShellEx\\{THUMBNAIL_HANDLER}"), None, CLSID_STR)?;
    }
    // STEP and IGES only while the desktop app is there to read them, and never in place of
    // another program's previews of them
    let app = cad_app().is_some();
    for ext in crate::cad::EXTENSIONS {
        let key = format!("Software\\Classes\\{ext}\\ShellEx\\{THUMBNAIL_HANDLER}");
        let current = reg_str(HKEY_CLASSES_ROOT, &format!("{ext}\\ShellEx\\{THUMBNAIL_HANDLER}"), None);
        let ours = current.as_deref().is_some_and(|v| v.eq_ignore_ascii_case(CLSID_STR));
        if app && (ours || current.is_none()) {
            set(&key, None, CLSID_STR)?;
        } else if !app && get(&key).is_some_and(|v| v.eq_ignore_ascii_case(CLSID_STR)) {
            delete_tree(&key);
        }
    }
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    Ok(())
}

fn unregister() {
    for ext in crate::EXTENSIONS.iter().chain(crate::cad::EXTENSIONS) {
        let key = format!("Software\\Classes\\{ext}\\ShellEx\\{THUMBNAIL_HANDLER}");
        // only remove the handler if it is still ours
        if get(&key).is_some_and(|v| v.eq_ignore_ascii_case(CLSID_STR)) {
            delete_tree(&key);
        }
    }
    delete_tree(&format!("Software\\Classes\\CLSID\\{CLSID_STR}"));
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

#[no_mangle]
extern "system" fn DllRegisterServer() -> HRESULT {
    match register() {
        Ok(()) => S_OK,
        Err(e) => e.code(),
    }
}

#[no_mangle]
extern "system" fn DllUnregisterServer() -> HRESULT {
    unregister();
    S_OK
}
