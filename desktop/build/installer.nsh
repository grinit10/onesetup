; Before the app is uninstalled, remove the onesetup command it added. Updates also run the uninstaller, and keep it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-terminal-command'
    Pop $0
  ${endIf}
!macroend
