; Also install the File Explorer thumbnail add-on (windows-thumbnails/). It installs per user, has its own entry in
; Settings > Apps, and stays if the app is removed. STEP and IGES previews are drawn by this app (resources\thumbnails\
; cadmesh.cjs), so the add-on finds the app under APP_KEY and registers for those files only while the app is here.
!define APP_KEY "Software\com.mohammadadib.viewer3d"
!define THUMBS_CLSID "{F09B83AC-6BC6-4E86-933B-56163A7ED9FC}"
!define THUMBS_HANDLER "{e357fccd-a995-4576-b01f-234630154e96}" ; IThumbnailProvider

!macro customInstall
  WriteRegStr HKCU "${APP_KEY}" "App" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  WriteRegStr HKCU "${APP_KEY}" "CadMesh" "$INSTDIR\resources\thumbnails\cadmesh.cjs"
  IfFileExists "$INSTDIR\resources\thumbnails\3DViewer-Thumbnails-Setup.exe" 0 +2
    ExecWait '"$INSTDIR\resources\thumbnails\3DViewer-Thumbnails-Setup.exe" /quiet'
!macroend

; Removes the add-on's previews of one CAD file type, if they're still its
!macro dropCadPreviews EXT
  ReadRegStr $0 HKCU "Software\Classes\${EXT}\ShellEx\${THUMBS_HANDLER}" ""
  ${If} $0 == "${THUMBS_CLSID}"
    DeleteRegKey HKCU "Software\Classes\${EXT}\ShellEx\${THUMBS_HANDLER}"
  ${EndIf}
!macroend

!macro customUnInstall
  ; An update uninstalls the old version first: everything stays
  ${IfNot} ${isUpdated}
    DeleteRegKey HKCU "${APP_KEY}"
    ; The add-on stays for STL, OBJ, PLY, 3MF and GLB, but can't draw STEP and IGES without the app
    !insertmacro dropCadPreviews ".step"
    !insertmacro dropCadPreviews ".stp"
    !insertmacro dropCadPreviews ".iges"
    !insertmacro dropCadPreviews ".igs"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)' ; SHCNE_ASSOCCHANGED
  ${EndIf}
!macroend
