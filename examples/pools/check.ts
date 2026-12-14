/**
 * The build-time check: loads every page model and runs the startup checks (the C# analyzers' rules) without
 * starting a server. Run it in CI: `npm run check`. A broken page model fails with its CRUD0xx code.
 */
import { createApp } from "./app.js";

try {
  const { engine } = createApp();
  console.log(`OK: ${engine.registry.all().map(p => p.id).join(", ")}`);
} catch (error) {
  console.error(String(error instanceof Error ? error.message : error));
  process.exit(1);
}
