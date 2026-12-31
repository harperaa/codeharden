import { wakeOnChecks } from "../../harden/ci-wake-tool";
import { hardenOwnerTools } from "../../harden/owner-grants/tools";
import { hardenVerificationTools } from "../../harden/verification/tools";
import type { AnyServerTool } from "../define";
import { askUser } from "./ask-user";
import {
  browserClick,
  browserEvaluate,
  browserNavigate,
  browserOpenDevServer,
  browserPress,
  browserType,
  browserWait,
} from "./browser";
import { browserBatch } from "./browser-batch";
import { browserDialog } from "./browser-dialog";
import { browserMouse } from "./browser-mouse";
import { browserFind, browserLogs, browserSnapshot } from "./browser-read";
import { browserScreenshot } from "./browser-screenshot";
import { browserSelect } from "./browser-select";
import { browserHover, browserTabs } from "./browser-tabs";
import { browserUpload } from "./browser-upload";
import { factoryTools } from "./factory";
import { factorySetupTools } from "./factory-setup";
import { finish } from "./finish";
import { generateImage } from "./generate-image";
import { githubTools } from "./github";
import { orchestratorTools } from "./orchestrator";
import { pmTools } from "./pm";
import { reportProgress } from "./report-progress";
import { shareToChat } from "./share-to-chat";
import { suggestFollowups } from "./suggest-followups";
import { wakeupTools } from "./wakeups";

/** Every CodeDen tool, in the order agents see them. Add new tools here (one file each). */
export const allTools: AnyServerTool[] = [
  reportProgress,
  askUser,
  shareToChat,
  suggestFollowups,
  finish,
  browserNavigate,
  browserSnapshot,
  browserFind,
  browserClick,
  browserType,
  browserPress,
  browserHover,
  browserMouse,
  browserSelect,
  browserUpload,
  browserDialog,
  browserTabs,
  browserBatch,
  browserScreenshot,
  browserLogs,
  browserWait,
  browserEvaluate,
  browserOpenDevServer,
  generateImage,
  ...orchestratorTools,
  ...pmTools,
  ...wakeupTools,
  ...githubTools,
  ...factoryTools,
  ...factorySetupTools,
  ...hardenVerificationTools,
  wakeOnChecks,
  ...hardenOwnerTools,
];
