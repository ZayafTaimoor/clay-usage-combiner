; Build through installer.py. Stage is a clean distribution tree, not a user profile.
#ifndef Stage
  #error Stage must be specified by installer.py
#endif
#define ClayId "Clay.Desktop"
#define ClayVersion "0.3.0"
#define ClayDir "{localappdata}\Programs\Clay"
#define ClayMutex "Local\Clay.Installed.Running"

[Setup]
AppId={#ClayId}
AppName=Clay Desktop
AppVersion={#ClayVersion}
VersionInfoVersion={#ClayVersion}.0
ArchitecturesAllowed=x64compatible and not arm64
MinVersion=10.0.17763
PrivilegesRequired=lowest
DefaultDirName={#ClayDir}
DisableDirPage=yes
UsePreviousAppDir=no
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\Clay.exe
UninstallLogMode=append
SetupIconFile=assets\clay.ico
OutputBaseFilename=ClaySetup
Compression=lzma2
SolidCompression=yes
SetupMutex=Local\Clay.Desktop.Setup
AppMutex={#ClayMutex}
CloseApplications=no
RestartApplications=no

; Inno logs individual installed files for uninstall, including across upgrades.
; Never sweep the install tree or touch Clay's separate data directories.
[Files]
Source: "{#Stage}\Clay.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs

Source: "{#Stage}\licenses\*"; DestDir: "{app}\licenses"; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\source\*"; DestDir: "{app}\source"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{userdesktop}\Clay Desktop"; Filename: "{app}\Clay.exe"; WorkingDir: "{app}"
Name: "{userprograms}\Clay Desktop"; Filename: "{app}\Clay.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\Clay.exe"; WorkingDir: "{app}"; Description: "Launch Clay"; Flags: postinstall nowait skipifsilent

[Code]
const
  WebViewKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebViewURL = 'https://developer.microsoft.com/microsoft-edge/webview2/consumer/';
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#ClayId}_is1';

function HasWebView(Root: Integer): Boolean;
var
  Value: String;
  Version: Int64;
begin
  Result := RegQueryStringValue(Root, WebViewKey, 'pv', Value) and
            StrToVersion(Value, Version) and (ComparePackedVersion(Version, 0) > 0);
end;

function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
  MessageText: String;
begin
  Result := HasWebView(HKCU) or HasWebView(HKLM32);
  if not Result then begin
    MessageText := 'Install Microsoft Edge WebView2 Evergreen Runtime, then run Clay Setup again.' + #13#10 + WebViewURL;
    Log(MessageText);
    if not WizardSilent then
      if MsgBox(MessageText + #13#10#13#10 + 'Open Microsoft''s download page?',
                mbConfirmation, MB_YESNO) = IDYES then
        ShellExec('open', WebViewURL, '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
  end;
end;

function IsEmptyDirectory(const Path: String): Boolean;
var
  Entry: TFindRec;
begin
  Result := False;
  if FindFirst(AddBackslash(Path) + '*', Entry) then begin
    try
      repeat
        if (Entry.Name <> '.') and (Entry.Name <> '..') then Exit;
      until not FindNext(Entry);
      Result := True;
    finally
      FindClose(Entry);
    end;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Target, PreviousDir, PreviousVersion: String;
  Installed, Incoming: Int64;
begin
  Target := ExpandConstant('{#ClayDir}');
  { The hidden directory page does not by itself prevent /DIR or /LOADINF. }
  if CompareText(ExpandConstant('{app}'), Target) <> 0 then
    Result := 'Clay must be installed in ' + Target
  else if CheckForMutexes('{#ClayMutex}') then
    Result := 'Close Clay before updating it.'
  else if RegKeyExists(HKCU, UninstallKey) then begin
    if not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', PreviousDir) or
       (CompareText(RemoveBackslashUnlessRoot(PreviousDir), Target) <> 0) or
       not RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', PreviousVersion) or
       not StrToVersion(PreviousVersion, Installed) or
       not StrToVersion('{#ClayVersion}', Incoming) then
      Result := 'Cannot verify the previous Clay installation. Setup will not overwrite it.'
    else if ComparePackedVersion(Installed, Incoming) > 0 then
      Result := 'A newer version of Clay is already installed.';
  end else if FileOrDirExists(Target) and not IsEmptyDirectory(Target) then
    Result := 'The Clay installation folder is already in use: ' + Target;
end;
