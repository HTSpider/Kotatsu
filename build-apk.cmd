@echo off
rem Builds Kotatsu's phone app (mobile\kotatsu.apk). Needed once, and again after changes to the app's own Android
rem parts: changes to Kotatsu's screens and server reach a linked phone from your PC by themselves.
rem Needs JDK 21 and the Android SDK. Set JAVA_HOME and ANDROID_HOME first if they aren't found below.
set "ROOT=%~dp0"
cd /d "%ROOT%mobile"
if not exist node_modules call npm install --no-audit --no-fund || exit /b 1
node tools\get-libnode.cjs || exit /b 1
node tools\get-wireproxy.cjs || exit /b 1
node node\build-node.mjs || exit /b 1
call npx cap sync android || exit /b 1
if not defined JAVA_HOME for /d %%J in ("C:\Program Files\Microsoft\jdk-21*") do set "JAVA_HOME=%%~fJ"
if not defined ANDROID_HOME set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
call "%ROOT%mobile\android\gradlew.bat" -p "%ROOT%mobile\android" assembleDebug --no-daemon -q || exit /b 1
copy /Y "%ROOT%mobile\android\app\build\outputs\apk\debug\app-debug.apk" "%ROOT%mobile\kotatsu.apk" >nul
rem Which build this is, so a linked phone can see your PC has a newer app.
node -e "const m=require(process.argv[1]);require('fs').writeFileSync(process.argv[2],JSON.stringify({versionCode:m.elements[0].versionCode}))" "%ROOT%mobile\android\app\build\outputs\apk\debug\output-metadata.json" "%ROOT%mobile\kotatsu-apk.json"
echo Built %ROOT%mobile\kotatsu.apk
