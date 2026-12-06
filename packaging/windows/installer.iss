; Audio Central's Windows installer (Inno Setup 6). Built by build.ps1, which passes
; AppVersion, StageDir (the folder it put together), OutputDir and IconFile.
;
; Installs for everyone into Program Files, lets phones on private (home) networks
; reach it through the firewall, and starts it now and when anyone signs in. Each
; person's settings, playlists and so on stay in their own app data folder, and are
; left there on uninstall.

#ifndef AppVersion
  #error Run build.ps1 instead of compiling this directly
#endif

[Setup]
AppId={{6F0D5D2E-7A43-4C3B-9F3E-0A9C2B6E4D71}
AppName=Audio Central
AppVersion={#AppVersion}
AppVerName=Audio Central {#AppVersion}
AppPublisher=Audio Central
AppPublisherURL=https://github.com/tomlingo/audio-central
DefaultDirName={autopf}\Audio Central
DefaultGroupName=Audio Central
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=AudioCentral-Setup-{#AppVersion}
SetupIconFile={#IconFile}
LicenseFile={#StageDir}\LICENSE.txt
UninstallDisplayIcon={app}\Audio Central.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
; Audio Central must be closed to update or remove it.
CloseApplications=yes
RestartApplications=no

[InstallDelete]
; Earlier versions ran on Node.js, from these folders.
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\app"
; Earlier versions had a full ffmpeg, with its DLLs; this one has a small one.
Type: filesandordirs; Name: "{app}\ffmpeg"
Type: files; Name: "{app}\licenses\ffmpeg README.txt"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Audio Central"; Filename: "{app}\Audio Central.exe"; Parameters: "--open"

[Tasks]
Name: "startup"; Description: "Start Audio Central when I sign in to Windows"; GroupDescription: "Starting:"

[Registry]
; Start with Windows for this user (the menu by the clock can turn it off again).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; \
  ValueName: "Audio Central"; ValueData: """{app}\Audio Central.exe"""; Tasks: startup; Flags: uninsdeletevalue

[Run]
; Phones and tablets at home reach Audio Central on this port; private networks only.
Filename: "{sys}\netsh.exe"; \
  Parameters: "advfirewall firewall add rule name=""Audio Central"" dir=in action=allow protocol=TCP localport=3000 profile=private program=""{app}\Audio Central.exe"""; \
  Flags: runhidden; StatusMsg: "Letting devices on your home network connect..."
Filename: "{app}\Audio Central.exe"; Parameters: "--open"; Description: "Open Audio Central"; \
  Flags: postinstall nowait skipifsilent runasoriginaluser

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Audio Central"""; \
  Flags: runhidden; RunOnceId: "RemoveFirewallRule"
Filename: "{sys}\taskkill.exe"; Parameters: "/IM ""Audio Central.exe"" /F"; Flags: runhidden; RunOnceId: "StopTray"

[Code]
// Updating: the old firewall rule is replaced, not doubled up.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="Audio Central"', '',
    SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
