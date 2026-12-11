[Setup]
AppId=InterviewIQ.Companion
AppName=InterviewIQ Companion
AppVersion={#CompanionVersion}
VersionInfoVersion={#CompanionVersion}.0
AppPublisher=InterviewIQ
AppPublisherURL=https://job-assist.wasmer.app/
DefaultDirName={localappdata}\Programs\InterviewIQ Companion
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0
DisableProgramGroupPage=yes
DefaultGroupName=InterviewIQ Companion
OutputDir={#CompanionOutput}
OutputBaseFilename=InterviewIQ-Companion-Windows-x64
Compression=lzma2/fast
SolidCompression=yes
AppMutex=Local\InterviewIQ.Companion
UninstallDisplayIcon={app}\InterviewIQCompanion.exe
#ifdef CompanionProduction
; ISCC invokes the named tool for its temporary uninstaller PE and the finished setup.
SignTool=companion
SignedUninstaller=yes
SignedUninstallerDir={#CompanionUninstallers}
SignToolRetryCount=0
#endif

[Tasks]
Name: "startup"; Description: "Start the companion when I sign in to Windows"; Flags: unchecked

[Files]
Source: "{#CompanionPayload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\InterviewIQ Companion"; Filename: "{app}\InterviewIQCompanion.exe"
Name: "{group}\InterviewIQ Companion (Repair)"; Filename: "{app}\InterviewIQCompanion.exe"; Parameters: "--repair"
Name: "{userstartup}\InterviewIQ Companion"; Filename: "{app}\InterviewIQCompanion.exe"; Tasks: startup

[Run]
; Silent verification lanes check the installed PE digests/signatures before invoking the launcher themselves.
Filename: "{app}\InterviewIQCompanion.exe"; Parameters: "--check-package"; Flags: runhidden waituntilterminated skipifsilent; StatusMsg: "Checking bundled runtime and Chromium..."
Filename: "{app}\InterviewIQCompanion.exe"; Description: "Open InterviewIQ Companion"; Flags: postinstall nowait skipifsilent unchecked
