---
name: godot-docs-4-7
description: "Godot 4.7 conventions and API patterns. Use when asking about Godot/GDScript, scene composition, signals, CharacterBody vs RigidBody, InputMap, @export/@onready/@rpc, Forward+/GI, AnimationTree/Tween, shaders, multiplayer, or export/plugin."
---

# Godot 4.7 reference

Read the chapter relevant to the question. Verify project-specific behavior in the project or editor.

## Chapter Index

| # | Title | Key Frameworks |
|---|-------|----------------|
| [ch01](chapters/ch01-introduction-and-philosophy.md) | Introduction & Design Philosophy | Scene/Node/Tree composition, signals, all-inclusive package |
| [ch02](chapters/ch02-step-by-step-first-2d-3d.md) | Step-by-Step: First 2D / 3D Game | Player + Mob + Main + HUD skeleton; `@onready` & InputMap |
| [ch03](chapters/ch03-gdscript-overview.md) | GDScript Overview & Language Reference | Static typing, `@export` / `@onready` / `@rpc`, `class_name` |
| [ch04](chapters/ch04-signals-resources-scenes.md) | Signals, Resources & Scenes | Signal flags, `Resource`, `PackedScene.instantiate()` |
| [ch05](chapters/ch05-best-practices.md) | Best Practices & Project Workflow | Autoloads, file conventions, VCS `.gitignore` |
| [ch06](chapters/ch06-2d-graphics-physics.md) | 2D Graphics, Tools & Physics | CanvasItem, TileMap, CharacterBody2D, layers/masks |
| [ch07](chapters/ch07-3d-graphics-physics.md) | 3D Graphics, Tools & Physics | Forward+/Mobile/Compatibility, NavigationAgent3D, LightmapGI |
| [ch08](chapters/ch08-shaders-audio-animation.md) | Shaders, Audio, Animation | `.gdshader`, AudioBus, AnimationTree/StateMachine, Tween |
| [ch09](chapters/ch09-rendering-materials.md) | Rendering, Materials & Lighting | WorldEnvironment, GI modes, SubViewport, LOD |
| [ch10](chapters/ch10-inputs-ui-tween.md) | Inputs, UI (Control), Tween | InputMap actions, Container layout, Tween chains |
| [ch11](chapters/ch11-networking-files.md) | Networking, Multiplayer & Files | `@rpc`, Spawner/Synchronizer, FileAccess, uid:// |
| [ch12](chapters/ch12-editor-export-plugin.md) | Editor, Exporting, Plugins & Debugging | EditorPlugin, `--export-pack`, `@tool`, performance monitor |

## Supporting Files

- [glossary.md](glossary.md) — every key term, alphabetized (Ch references)
- [patterns.md](patterns.md) — 15 reusable recipes with trade-offs
- [cheatsheet.md](cheatsheet.md) — body decision matrix, layer-bit convention, anti-pattern table, tells-and-smells
