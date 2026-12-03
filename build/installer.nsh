; WarpDrop Windows Installer Firewall Hook
; Automatically allows WarpDrop LAN ports (TCP 41235 / UDP 41234) on BOTH Public & Private networks
; so non-technical users never hit Windows Defender Firewall blocks or cryptic prompts.

!macro customInstall
  DetailPrint "Configuring Windows Defender Firewall rules for WarpDrop..."
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop TCP"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop UDP"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop App"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="WarpDrop TCP" dir=in action=allow protocol=TCP localport=41235 profile=any'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="WarpDrop UDP" dir=in action=allow protocol=UDP localport=41234 profile=any'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="WarpDrop App" dir=in action=allow program="$INSTDIR\WarpDrop.exe" profile=any'
!macroend

!macro customUnInstall
  DetailPrint "Removing WarpDrop Windows Defender Firewall rules..."
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop TCP"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop UDP"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="WarpDrop App"'
!macroend
