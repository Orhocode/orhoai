#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RunManager } from "@orhoai/core";
import { createServer } from "./server.js";

// stdout carries the MCP protocol; anything for humans goes to stderr.
const server = createServer(new RunManager());
await server.connect(new StdioServerTransport());
console.error("OrhoAI MCP server ready (stdio).");
