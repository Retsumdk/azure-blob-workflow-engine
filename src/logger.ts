import type { Logger } from "./types.js";

function stamp(): string {
  return new Date().toISOString();
}

export const consoleLogger: Logger = {
  info(message: string): void {
    console.log(`[INFO] ${stamp()} ${message}`);
  },
  error(message: string): void {
    console.error(`[ERROR] ${stamp()} ${message}`);
  },
};

export const silentLogger: Logger = {
  info(_message: string): void {},
  error(_message: string): void {},
};
