import assert from "node:assert/strict";
import {
  unlinkSync,
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
const read = (f) => readFileSync(f, "utf8");
const main = "android/app/src/main/";
const overlays = [
  "AndroidManifest.xml",
  "java/dev/siriuslife/preview/MainActivity.java",
];
const assets = main + "assets/";
const cap = (...args) =>
  assert.equal(
    spawnSync(
      process.execPath,
      ["node_modules/@capacitor/cli/bin/capacitor", ...args],
      { stdio: "inherit" },
    ).status,
    0,
  );
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
function config() {
  assert.deepEqual(JSON.parse(read("capacitor.config.json")), {
    appId: "dev.siriuslife.preview",
    appName: "Sirius Life Preview",
    webDir: "www",
    loggingBehavior: "none",
    server: {
      hostname: "localhost",
      androidScheme: "https",
      cleartext: false,
      allowNavigation: [],
    },
    android: { allowMixedContent: false, webContentsDebuggingEnabled: false },
  });
}
function bundle() {
  const root = "../app/web/dist/";
  const html = read(root + "index.html");
  const files = [
    ...html.matchAll(/(?:src|href)="\/(assets\/index-[\w-]+\.(?:js|css))"/g),
  ].map((x) => x[1]);
  assert.equal(files.length, 2);
  const js = files.find((f) => f.endsWith(".js")),
    css = files.find((f) => f.endsWith(".css"));
  assert(js && css);
  return {
    "index.html": `<!doctype html><html lang="ru"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sirius Life Preview</title><link rel="stylesheet" href="/${css}">
<script type="module" src="/${js}"></script></head>
<body><section role="status">Предпросмотр Android · Сервер отключён. Вход недоступен.</section>
<fieldset disabled inert><div id="root"></div></fieldset></body></html>`,
    [js]: read(root + js),
    [css]: read(root + css),
  };
}
function sync() {
  config();
  const files = bundle();
  mkdirSync("www/assets", { recursive: true });
  for (const [name, data] of Object.entries(files))
    writeFileSync("www/" + name, data);
  for (const f of readdirSync("www/assets")) {
    if (/^index-[\w-]+\.(js|css)$/.test(f) && !files["assets/" + f])
      unlinkSync("www/assets/" + f);
  }
  assert.deepEqual(readdirSync("www").sort(), ["assets", "index.html"]);
  assert.deepEqual(
    readdirSync("www/assets").sort(),
    Object.keys(files)
      .slice(1)
      .map((f) => f.slice(7))
      .sort(),
  );
  if (!existsSync("android")) cap("add", "android");
  for (const path of overlays)
    copyFileSync(path.split("/").at(-1), main + path);
  cap("sync", "android");
  check();
}
function check() {
  assert.deepEqual(JSON.parse(read(assets + "capacitor.plugins.json")), []);
  config();
  assert.deepEqual(
    JSON.parse(read(assets + "capacitor.config.json")),
    JSON.parse(read("capacitor.config.json")),
  );
  for (const path of overlays)
    assert.equal(read(main + path), read(path.split("/").at(-1)));
  for (const [file, data] of Object.entries(bundle()))
    assert.equal(read(assets + "public/" + file), data);
  assert.match(
    read("AndroidManifest.xml"),
    /android:usesCleartextTraffic="false"/,
  );
  assert.match(
    read("AndroidManifest.xml"),
    /android.permission.INTERNET" tools:node="remove"/,
  );
  assert.match(read("MainActivity.java"), /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(read("android/app/capacitor.build.gradle"), /VERSION_21/);
  for (const [name, v] of Object.entries({ min: 24, target: 36, compile: 36 }))
    assert(
      read("android/variables.gradle").includes(name + "SdkVersion = " + v),
    );
  console.log("Android preview assets and source policy OK");
}
function doctor() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin", "javac")
    : "javac";
  const j = spawnSync(java, ["-version"], { encoding: "utf8" });
  const missing = [];
  if (!/^javac 21\./.test(j.stdout || ""))
    missing.push("JDK 21 (JAVA_HOME or PATH)");
  for (const f of [
    "platforms/android-36/android.jar",
    "build-tools/35.0.0/" +
      (process.platform === "win32" ? "aapt2.exe" : "aapt2"),
  ])
    if (!sdk || !existsSync(join(sdk, f))) missing.push("ANDROID_HOME/" + f);
  if (missing.length) {
    console.error("Missing prerequisites:", missing.join(", "));
    process.exitCode = 1;
    return false;
  }
  return true;
}
switch (process.argv[2]) {
  case "doctor":
    doctor();
    break;
  case "sync":
    sync();
    break;
  case "check":
    check();
    break;
  case "build":
    if (doctor()) {
      sync();
      const win = process.platform === "win32";
      const result = spawnSync(
        win ? "cmd.exe" : "sh",
        [
          ...(win ? ["/d", "/c", "gradlew.bat"] : ["gradlew"]),
          "--no-daemon",
          "-Pandroid.builder.sdkDownload=false",
          ":app:assembleDebug",
        ],
        { cwd: "android", stdio: "inherit" },
      );
      assert.equal(result.status, 0);
    }
    break;
  default:
    throw Error("Unknown command");
}
