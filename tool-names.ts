// The agents' Rex tools' installed names: named under the Rex tools kind (`aranw.rex.tools`), beside its own make,
// config and switch, for the worker facet that installs them (`agent-tools.ts` and `worker.ts`). Data only.

import { agentKind, agentTool } from "@earendil-works/pi-roam/v1";
import { RexToolsKind } from "./contract.ts";

/** The tools' namespace: the Rex tools kind's. */
export const REX_TOOLS = agentKind(RexToolsKind.name);

/** `aranw__rex__tools__hosts`: the Rex hosts this machine knows, with reachability on request. */
export const REX_HOSTS = agentTool(RexToolsKind.name, "hosts");

/** `aranw__rex__tools__sessions`: Rex sessions on a host. */
export const REX_SESSIONS = agentTool(RexToolsKind.name, "sessions");

/** `aranw__rex__tools__session`: a Rex session's tabs (windows), layout and blocks. */
export const REX_SESSION = agentTool(RexToolsKind.name, "session");

/** `aranw__rex__tools__block`: a Rex block's (pane's) details and live process state. */
export const REX_BLOCK = agentTool(RexToolsKind.name, "block");

/** `aranw__rex__tools__capture`: a Rex block's output. */
export const REX_CAPTURE = agentTool(RexToolsKind.name, "capture");

/** `aranw__rex__tools__forwards`: Rex port forwards on a host. */
export const REX_FORWARDS = agentTool(RexToolsKind.name, "forwards");

/** `aranw__rex__tools__new_session`: a new Rex session. */
export const REX_NEW_SESSION = agentTool(RexToolsKind.name, "new_session");

/** `aranw__rex__tools__run`: a command in a new Rex tab or split. */
export const REX_RUN = agentTool(RexToolsKind.name, "run");

/** `aranw__rex__tools__send`: text or keys into a Rex block. */
export const REX_SEND = agentTool(RexToolsKind.name, "send");

/** `aranw__rex__tools__close`: close a Rex block, tab or session. */
export const REX_CLOSE = agentTool(RexToolsKind.name, "close");

/** `aranw__rex__tools__rename`: rename a Rex session, tab or block. */
export const REX_RENAME = agentTool(RexToolsKind.name, "rename");

/** `aranw__rex__tools__copy_to_host`: copy files from This device to a Rex host. */
export const REX_COPY_TO_HOST = agentTool(RexToolsKind.name, "copy_to_host");

/** `aranw__rex__tools__copy_from_host`: copy files from a Rex host to This device. */
export const REX_COPY_FROM_HOST = agentTool(RexToolsKind.name, "copy_from_host");

/** `aranw__rex__tools__new_forward`: open raw `rex forward new` -L/-R forwards. */
export const REX_NEW_FORWARD = agentTool(RexToolsKind.name, "new_forward");

/** `aranw__rex__tools__open_forward`: forward a Rex-side target to This device. */
export const REX_OPEN_FORWARD = agentTool(RexToolsKind.name, "open_forward");

/** `aranw__rex__tools__share_forward`: expose a local target on the Rex server. */
export const REX_SHARE_FORWARD = agentTool(RexToolsKind.name, "share_forward");

/** `aranw__rex__tools__close_forward`: close Rex port forwards. */
export const REX_CLOSE_FORWARD = agentTool(RexToolsKind.name, "close_forward");
