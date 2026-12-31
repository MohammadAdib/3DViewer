//! One-file installer for the 3D Viewer File Explorer thumbnails.
//! Installs for the current user only (no admin rights) into %LOCALAPPDATA%\Programs,
//! registers the thumbnail handler and adds an entry to Settings › Apps for uninstalling.
//!
//!   3DViewer-Thumbnails-Setup.exe               install (asks first)
//!   3DViewer-Thumbnails-Setup.exe /uninstall    remove
//!   add /quiet to either for no dialogs

#![windows_subsystem = "windows"]

use std::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::{env, fs};

use windows::core::{HRESULT, HSTRING, PCSTR, PCWSTR};
use windows::Win32::Foundation::{FreeLibrary, ERROR_SUCCESS};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::System::Registry::{RegDeleteTreeW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_DWORD, REG_SZ};
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_YESNO};

const DLL: &[u8] = include_bytes!(env!("THUMBS_DLL"));
const DLL_NAME: &str = "viewer3d_thumbs.dll";
const PRODUCT: &str = "3D Viewer Thumbnails";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Viewer3DThumbnails";
const FORMATS: &str = "STL, OBJ, PLY, 3MF and GLB";

fn main() {
    let args: Vec<String> = env::args().skip(1).map(|a| a.to_ascii_lowercase()).collect();
    let has = |names: &[&str]| args.iter().any(|a| names.contains(&a.as_str()));
    let quiet = has(&["/quiet", "/q", "/s", "--quiet", "-q"]);
    let result = if has(&["/uninstall", "/u", "--uninstall", "-u"]) {
        uninstall(quiet)
    } else {
        install(quiet)
    };
    match result {
        Ok(Some(msg)) if !quiet => message(&msg, false),
        Ok(_) => {}
        Err(e) => {
            if !quiet {
                message(&e, true)
            }
            std::process::exit(1);
        }
    }
}

fn message(text: &str, error: bool) {
    let style = if error { MB_OK | MB_ICONERROR } else { MB_OK | MB_ICONINFORMATION };
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(PRODUCT), style) };
}

fn ask(text: &str) -> bool {
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(PRODUCT), MB_YESNO | MB_ICONQUESTION) == IDYES }
}

fn install_dir() -> Result<PathBuf, String> {
    let base = env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA is not set")?;
    Ok(PathBuf::from(base).join("Programs").join(PRODUCT))
}

/// Writes `bytes` to `path`. If the old file is locked (Explorer still has the DLL loaded),
/// it is renamed aside first (allowed for loaded DLLs) and cleaned up on a later run.
fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    if fs::write(path, bytes).is_ok() {
        return Ok(());
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let aside = path.with_extension(format!("{stamp}.old"));
    fs::rename(path, &aside).map_err(|e| format!("Couldn't replace {}: {e}", path.display()))?;
    fs::write(path, bytes).map_err(|e| format!("Couldn't write {}: {e}", path.display()))
}

fn clean_old(dir: &Path) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.path().extension().is_some_and(|x| x == "old") {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Calls DllRegisterServer / DllUnregisterServer on the given DLL.
fn call_dll(dll: &Path, export: &str) -> Result<(), String> {
    unsafe {
        let h = LoadLibraryW(&HSTRING::from(dll.as_os_str())).map_err(|e| format!("Couldn't load {}: {e}", dll.display()))?;
        let name = format!("{export}\0");
        let result = match GetProcAddress(h, PCSTR(name.as_ptr())) {
            Some(f) => {
                let f: unsafe extern "system" fn() -> HRESULT = std::mem::transmute(f);
                f().ok().map_err(|e| format!("{export} failed: {e}"))
            }
            None => Err(format!("{export} is missing from {}", dll.display())),
        };
        let _ = FreeLibrary(h);
        result
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn set_str(name: &str, value: &str) -> Result<(), String> {
    let (k, n, v) = (wide(UNINSTALL_KEY), wide(name), wide(value));
    let err = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), REG_SZ.0, Some(v.as_ptr() as *const c_void), (v.len() * 2) as u32) };
    if err == ERROR_SUCCESS { Ok(()) } else { Err(format!("Couldn't write the Apps entry ({})", err.0)) }
}

fn set_dword(name: &str, value: u32) -> Result<(), String> {
    let (k, n) = (wide(UNINSTALL_KEY), wide(name));
    let err = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), REG_DWORD.0, Some(&value as *const u32 as *const c_void), 4) };
    if err == ERROR_SUCCESS { Ok(()) } else { Err(format!("Couldn't write the Apps entry ({})", err.0)) }
}

fn install(quiet: bool) -> Result<Option<String>, String> {
    if !quiet
        && !ask(&format!(
            "Show previews of 3D models in File Explorer?\n\n\
             This adds thumbnails for {FORMATS} files, drawn the way 3D Viewer shows them, \
             and for STEP and IGES files when the 3D Viewer desktop app is installed. \
             It installs for your Windows account only and doesn't need admin rights.\n\n\
             Install now?"
        ))
    {
        return Ok(None);
    }
    let dir = install_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    clean_old(&dir);

    let dll = dir.join(DLL_NAME);
    replace_file(&dll, DLL)?;
    let uninstaller = dir.join("uninstall.exe");
    let me = env::current_exe().map_err(|e| e.to_string())?;
    if !same_file(&me, &uninstaller) {
        let bytes = fs::read(&me).map_err(|e| format!("Couldn't read the installer: {e}"))?;
        replace_file(&uninstaller, &bytes)?;
    }
    call_dll(&dll, "DllRegisterServer")?;

    let u = uninstaller.display().to_string();
    set_str("DisplayName", PRODUCT)?;
    set_str("DisplayVersion", env!("CARGO_PKG_VERSION"))?;
    set_str("Publisher", "Mohammad Adib")?;
    set_str("DisplayIcon", &format!("{u},0"))?;
    set_str("InstallLocation", &dir.display().to_string())?;
    set_str("UninstallString", &format!("\"{u}\" /uninstall"))?;
    set_str("QuietUninstallString", &format!("\"{u}\" /uninstall /quiet"))?;
    set_str("URLInfoAbout", "https://mohammadadib.github.io/3DViewer/")?;
    set_dword("NoModify", 1)?;
    set_dword("NoRepair", 1)?;
    set_dword("EstimatedSize", ((DLL.len() * 2) / 1024) as u32)?;

    Ok(Some(format!(
        "{PRODUCT} is installed.\n\n\
         File Explorer now shows previews for {FORMATS} files. \
         If a folder is already open, press F5 to refresh it.\n\n\
         To remove it later, go to Settings › Apps › Installed apps."
    )))
}

fn uninstall(quiet: bool) -> Result<Option<String>, String> {
    if !quiet && !ask(&format!("Remove {PRODUCT}?\n\nFile Explorer will go back to showing plain icons for 3D model files.")) {
        return Ok(None);
    }
    let dir = install_dir()?;
    let dll = dir.join(DLL_NAME);
    if dll.exists() {
        call_dll(&dll, "DllUnregisterServer")?;
    } else {
        // installed files are gone: unregister with the embedded copy so no stale keys remain
        let tmp = env::temp_dir().join(format!("viewer3d_thumbs_{}.dll", std::process::id()));
        fs::write(&tmp, DLL).map_err(|e| e.to_string())?;
        let r = call_dll(&tmp, "DllUnregisterServer");
        let _ = fs::remove_file(&tmp);
        r?;
    }
    let k = wide(UNINSTALL_KEY);
    unsafe {
        let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()));
        let _ = windows::Win32::System::Registry::RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()));
    }
    // Remove the folder once this process (possibly uninstall.exe itself) has exited.
    // Explorer may keep the DLL loaded for a little while; anything locked is retried on reinstall.
    let _ = fs::remove_file(&dll);
    if dir.ends_with(PRODUCT) && dir.exists() {
        let _ = std::process::Command::new("cmd.exe")
            .raw_arg(format!("/d /c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{}\"", dir.display()))
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn();
    }
    Ok(Some(format!("{PRODUCT} has been removed.")))
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}
