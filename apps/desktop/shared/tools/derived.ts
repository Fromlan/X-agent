/** Deduplicate permission names while retaining existing preference compatibility. */
import { deriveToolList } from "./derive";
import { AVAILABLE_TOOLS } from "./available";
import { GODOT_TOOLS } from "./godot";
import { WEB_TOOLS } from "./web";

/** All builtins, opt-in web tools and Godot editor tools, in declaration order. */
export const ALL_TOGGLEABLE_TOOLS = deriveToolList(AVAILABLE_TOOLS, WEB_TOOLS, GODOT_TOOLS);
