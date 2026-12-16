[Setup]
AppId={{8D7E4A10-3C8B-4B9E-A5F2-91F0C6B2E410}
AppName=TokRank
AppVersion=1.0.0
AppPublisher=TokRank
DefaultDirName={localappdata}\TokRank
DefaultGroupName=TokRank
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\..\dist
OutputBaseFilename=TokRank-Windows-Setup
Compression=lzma
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le Bureau"; GroupDescription: "Raccourcis :"
Name: "startup"; Description: "Lancer TokRank au démarrage de Windows"; GroupDescription: "Démarrage :"

[Files]
Source: "..\..\dist\win-stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\TokRank"; Filename: "{app}\TokRank.exe"
Name: "{autodesktop}\TokRank"; Filename: "{app}\TokRank.exe"; Tasks: desktopicon
Name: "{userstartup}\TokRank"; Filename: "{app}\TokRank.exe"; Tasks: startup

[Run]
Filename: "{app}\TokRank.exe"; Description: "Lancer TokRank maintenant"; Flags: nowait postinstall skipifsilent
