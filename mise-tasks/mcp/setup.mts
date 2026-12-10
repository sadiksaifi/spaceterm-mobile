#!/usr/bin/env node
//MISE description="Generate project-local MCP configs for Claude Code, Codex, and Pi"

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const { mcpServers }: { mcpServers: Record<string, { command: string; args: string[] }> } =
  JSON.parse(await readFile(".agents/mcp.json", "utf8"));

const json = `${JSON.stringify({ mcpServers }, null, 2)}\n`;
const toml = Object.entries(mcpServers)
  .map(
    ([name, { command, args }]) =>
      `[mcp_servers.${JSON.stringify(name)}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`,
  )
  .join("\n");

const configs = {
  ".mcp.json": json,
  ".codex/config.toml": toml,
  ".pi/mcp.json": json,
};

for (const [path, contents] of Object.entries(configs)) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  console.log(`Wrote ${path}`);
}
