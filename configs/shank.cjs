const path = require("path");
const fs = require("fs");
const { execFileSync, spawnSync } = require("child_process");

const idlDir = path.join(__dirname, "..", "idls");
const binaryInstallDir = path.join(__dirname, "..", ".crates");
const programDir = path.join(__dirname, "..", "programs");

// anchor-cli parses the IDL straight from the source, so there is no SBF
// build. `anchor build --idl` would need `cargo build-bpf`, which Solana CLI
// 2.0+ no longer ships. 0.27.0 is the anchor-cli the committed IDLs came from.
const anchorVersion = "0.27.0";
const anchorBin = path.join(binaryInstallDir, "bin", "anchor");

const programs = [
  {
    name: "candy_machine_core",
    id: "CndyV3LdqHUfDLmE5naZjVN8rBZz4tqhdefbAnjHG3JR",
    path: path.join(programDir, "candy-machine-core", "program"),
  },
  {
    name: "candy_guard",
    id: "Guard1JwRhJkVH6XZhzoYxeBVQe872VH6QggF4BWmS9g",
    path: path.join(programDir, "candy-guard", "program"),
  },
];

function installedAnchorVersion() {
  if (!fs.existsSync(anchorBin)) return undefined;
  return execFileSync(anchorBin, ["--version"], { encoding: "utf8" })
    .trim()
    .split(" ")
    .pop();
}

// anchor-cli 0.27's lockfile pins `time` 0.3.x versions that do not compile
// on Rust 1.80+, so build it with the toolchain CI uses for IDL generation
// (IDL_RUST_VERSION, falling back to RUST_VERSION).
function idlRustVersion() {
  const env = fs.readFileSync(path.join(__dirname, "..", ".github", ".env"), "utf8");
  const pin = (key) => env.match(new RegExp(`^${key}=(.+)$`, "m"))?.[1].trim();
  return process.env.IDL_RUST_VERSION ?? pin("IDL_RUST_VERSION") ?? pin("RUST_VERSION");
}

// Without rustup the active toolchain is used, so it must predate 1.80.
function cargoCommand() {
  if (spawnSync("rustup", ["--version"], { stdio: "ignore" }).status === 0) {
    const toolchain = idlRustVersion();
    execFileSync("rustup", ["toolchain", "install", toolchain, "--profile", "minimal"], {
      stdio: "inherit",
    });
    return ["rustup", "run", toolchain, "cargo"];
  }

  const rustc = execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim();
  const [major, minor] = rustc.split(" ")[1].split(".").map(Number);
  if (major > 1 || minor >= 80) {
    throw new Error(
      `anchor-cli ${anchorVersion} does not build on ${rustc}; install Rust ${idlRustVersion()} (or rustup).`
    );
  }
  return ["cargo"];
}

function ensureAnchorCli() {
  if (installedAnchorVersion() === anchorVersion) return;
  const [cargo, ...cargoArgs] = cargoCommand();
  execFileSync(
    cargo,
    [
      ...cargoArgs,
      "install",
      "--root",
      binaryInstallDir,
      "--locked",
      "--force",
      "anchor-cli",
      "--version",
      anchorVersion,
    ],
    { stdio: "inherit" }
  );
}

function anchorLangVersion(programPath) {
  const cargoToml = fs.readFileSync(path.join(programPath, "Cargo.toml"), "utf8");
  const match = cargoToml.match(/^anchor-lang\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/m);
  return match ? match[1] ?? match[2] : undefined;
}

ensureAnchorCli();

for (const program of programs) {
  const idlPath = path.join(idlDir, `${program.name}.json`);
  execFileSync(anchorBin, ["idl", "parse", "--file", "src/lib.rs", "--out", idlPath], {
    cwd: program.path,
    stdio: "inherit",
  });

  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  idl.metadata = {
    ...idl.metadata,
    address: program.id,
    origin: "anchor",
    binaryVersion: anchorVersion,
    libVersion: anchorLangVersion(program.path),
  };
  fs.writeFileSync(idlPath, JSON.stringify(idl, null, 2));
  console.log(`Generated ${program.name} IDL at ${idlPath}.`);
}
