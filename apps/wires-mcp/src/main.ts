import { createOfflineRuntime } from "@wires/wires-core";
import { connectStdio } from "./server.js";

const runtime = createOfflineRuntime();
await connectStdio(runtime);
