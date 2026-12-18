import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function checkRelease(tag) {
  const { version: desktop } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  if (!versionPattern.test(desktop) || lock.version !== desktop || lock.packages?.[""]?.version !== desktop) {
    throw new Error("La versión del escritorio debe ser X.Y.Z y coincidir en package.json y package-lock.json.");
  }

  const config = read("ios/Version.xcconfig");
  const iosVersion = /^MARKETING_VERSION\s*=[ \t]*(\S+)[ \t]*$/m.exec(config)?.[1];
  const build = /^CURRENT_PROJECT_VERSION\s*=[ \t]*(\S+)[ \t]*$/m.exec(config)?.[1];
  if (!iosVersion || !versionPattern.test(iosVersion) || !build || !/^[1-9]\d*$/.test(build)) {
    throw new Error("ios/Version.xcconfig debe tener una versión X.Y.Z y un número de build entero positivo.");
  }

  const desktopTag = `v${desktop}`;
  const iosTag = `ios/v${iosVersion}-build.${build}`;
  if (tag) {
    if (tag !== desktopTag && tag !== iosTag) {
      throw new Error(`La etiqueta ${tag} no coincide con ${desktopTag} ni con ${iosTag}.`);
    }
    const heading = tag === desktopTag ? `[${desktop}]` : `[iOS ${iosVersion} (${build})]`;
    const sections = read("CHANGELOG.md").split(/^## /m).slice(1);
    const notes = sections.find((section) => section.startsWith(`${heading} — `));
    if (!notes || !/^- \S/m.test(notes)) {
      throw new Error(`Falta la sección con fecha y novedades «${heading}» en CHANGELOG.md.`);
    }
  }

  process.stdout.write(`Escritorio: ${desktopTag}\niPhone: ${iosVersion} (${build}) · ${iosTag}\n`);
}

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write("Uso: npm run release:check -- [etiqueta]\nSin etiqueta, solo comprueba y muestra las versiones locales.\n");
    process.exitCode = args.length > 1 ? 1 : 0;
  } else {
    checkRelease(args[0]);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
