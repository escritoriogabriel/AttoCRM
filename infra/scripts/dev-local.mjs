import { existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { createConnection } from "node:net";
import process from "node:process";

const root = process.cwd();
const apiDir = join(root, "apps", "api");
const envFile = join(root, ".env");
const apiEnvFile = join(apiDir, ".env");
const isWindows = process.platform === "win32";
const pnpm = isWindows ? "pnpm.cmd" : "pnpm";

function fail(message) {
  console.error(`\n[AttoCRM] ${message}`);
  process.exit(1);
}

function commandExists(command, args = ["--version"]) {
  const result = spawnSync(command, args, { stdio: "ignore", shell: isWindows });
  return !result.error && result.status === 0;
}

function run(command, args, options = {}) {
  console.log(`[AttoCRM] ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", shell: isWindows, cwd: root, ...options });
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
}

function portOpen(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const finish = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

if (!commandExists("node", ["--version"])) fail("Node.js 22+ é obrigatório.");
if (!commandExists(pnpm, ["--version"])) fail("pnpm 10.18.3+ é obrigatório.");
if (!existsSync(envFile)) {
  const example = join(root, ".env.example");
  if (!existsSync(example)) fail(".env.example não foi encontrado.");
  copyFileSync(example, envFile);
  console.log("[AttoCRM] .env criado a partir de .env.example; revise os segredos antes de continuar.");
}

mkdirSync(dirname(apiEnvFile), { recursive: true });
copyFileSync(envFile, apiEnvFile);

if (!isWindows && commandExists("systemctl", ["--version"])) {
  spawnSync("sudo", ["systemctl", "start", "postgresql", "redis-server"], { stdio: "ignore" });
}

if (!(await portOpen("127.0.0.1", 5432))) {
  fail(isWindows
    ? "PostgreSQL não respondeu em localhost:5432. Verifique se o serviço postgresql-x64-18 está Running."
    : "PostgreSQL não está disponível em localhost:5432.");
}
if (!(await portOpen("127.0.0.1", 6379))) {
  fail(isWindows
    ? "Redis não respondeu em localhost:6379. Inicie o Redis/WSL ou um serviço Redis compatível e execute novamente."
    : "Redis não está disponível em localhost:6379.");
}

run(pnpm, ["--filter", "@attocrm/api", "prisma:generate"]);
run(pnpm, ["--filter", "@attocrm/api", "exec", "prisma", "migrate", "deploy"]);
run(pnpm, ["db:seed"]);

console.log("[AttoCRM] Iniciando Web e API. Use Ctrl+C para encerrar.");
const child = spawn(pnpm, ["dev"], { stdio: "inherit", shell: isWindows, cwd: root, env: process.env });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
