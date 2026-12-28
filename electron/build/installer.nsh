; Also install the File Explorer thumbnail add-on (STL, OBJ, PLY, 3MF, GLB previews).
; It installs per user, has its own entry in Settings > Apps, and stays if the app is removed.
!macro customInstall
  IfFileExists "$INSTDIR\resources\thumbnails\3DViewer-Thumbnails-Setup.exe" 0 +2
    ExecWait '"$INSTDIR\resources\thumbnails\3DViewer-Thumbnails-Setup.exe" /quiet'
!macroend
