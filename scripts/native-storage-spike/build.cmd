@echo off
setlocal
rem Existing installed tools only. No package manager, downloads or app linkage.
cd /d "%~dp0\..\.."
if not exist ".local\checkpoint-062" mkdir ".local\checkpoint-062"
set "PATH=C:\Program Files (x86)\Microsoft Visual Studio\Installer;%PATH%"
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /sdl /guard:cf /DUNICODE /D_UNICODE /MT /Fo".local\checkpoint-062\probe.obj" /Fe".local\checkpoint-062\probe.exe" "scripts\native-storage-spike\probe.cpp" /link /DYNAMICBASE /NXCOMPAT /guard:cf advapi32.lib crypt32.lib
exit /b %errorlevel%