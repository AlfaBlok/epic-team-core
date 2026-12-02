// the tree worker for tests, with the same ticket index stand-in the test thread has (ticketIndexSetup.ts),
// so a worker answer can be compared with the inline one. Production threads both open the one real index file.
import { register } from "tsx/esm/api";

register();
await import("./ticketIndexSetup.ts");
await import("../src/adapters/treeWorker.ts");
