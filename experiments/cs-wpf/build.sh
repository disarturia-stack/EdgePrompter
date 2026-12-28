#!/usr/bin/env bash
# Build the C# WPF prototype with the built-in .NET Framework 4.8 C# compiler.
set -euo pipefail
cd "$(dirname "$0")"
export MSYS_NO_PATHCONV=1
CSC="/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
REF="C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework\\v4.8"
mkdir -p bin
"$CSC" -nologo -target:winexe -platform:x64 -optimize+ -noconfig -nostdlib+ \
  -out:bin\\EdgePrompterWpf.exe \
  -r:"$REF\\mscorlib.dll" \
  -r:"$REF\\System.dll" \
  -r:"$REF\\System.Core.dll" \
  -r:"$REF\\System.Xaml.dll" \
  -r:"$REF\\WindowsBase.dll" \
  -r:"$REF\\PresentationCore.dll" \
  -r:"$REF\\PresentationFramework.dll" \
  -r:"$REF\\System.Windows.Forms.dll" \
  -r:"$REF\\System.Drawing.dll" \
  'src\Note.cs' 'src\Native.cs' 'src\MarkdownRenderer.cs' 'src\NoteWindow.cs' 'src\ApiServer.cs' 'src\EpApp.cs' 'src\Program.cs'
ls -la bin/EdgePrompterWpf.exe
