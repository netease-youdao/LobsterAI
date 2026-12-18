!define LOBSTER_REMOTE_CLEANUP_SCRIPT "${__FILEDIR__}\support\remote-identity\after-profile-removal.ps1"

!macro LobsterCleanRemovedProfileIdentity
  ${IfNot} ${isUpdated}
  ${AndIf} $isDeleteAppData == "1"
    !insertmacro ResolveTrustedPowerShell
    ${If} $lobsterTrustedPowerShellPath != ""
      InitPluginsDir
      File "/oname=$PLUGINSDIR\lobster-clean-identity.ps1" "${LOBSTER_REMOTE_CLEANUP_SCRIPT}"
      SetShellVarContext current
      Push '"$lobsterTrustedPowerShellPath" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\lobster-clean-identity.ps1" -AppData "$APPDATA"'
      !insertmacro LobsterExecHiddenExitCode
      Pop $0
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
      DetailPrint "Remote identity cleanup exit: $0"
    ${EndIf}
  ${EndIf}
!macroend
