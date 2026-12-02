!macro customUnInstall
  MessageBox MB_YESNO|MB_ICONQUESTION "Remove all Kraeon user data (guides, images, videos, settings) from this computer?$\r$\n$\r$\nChoose No to keep your guides for a future reinstall." /SD IDNO IDYES removeData IDNO keepData
  removeData:
    RMDir /r "$APPDATA\Kraeon"
    RMDir /r "$APPDATA\kraeon"
  keepData:
!macroend
