/** Enforce syntax-based safety and process-boundary rules without adding a formatter or changing unrelated files. */
import { parse } from "@babel/parser";
import { parse as parseCss } from "postcss";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";
const NODE_MODULES = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));

type Expression = Extract<ReturnType<typeof parse>["program"]["body"][number], { type: "ExpressionStatement" }>["expression"];
type TemplatePart = Extract<Expression, { type: "TemplateLiteral" }>["expressions"][number];

/** Fold only string expressions. Never evaluate identifiers or call user code. */
function staticString(node: TemplatePart | undefined): string | undefined {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    const left = staticString(node.left);
    const right = staticString(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (node?.type === "TemplateLiteral") {
    let result = "";
    for (const [index, part] of node.quasis.entries()) {
      if (part.value.cooked == null) return;
      result += part.value.cooked;
      if (index < node.expressions.length) {
        const value = staticString(node.expressions[index]);
        if (value === undefined) return;
        result += value;
      }
    }
    return result;
  }
}

/** Check source AST, ignoring comments and string examples rather than relying on grep. */
export function lintSource(path: string, text: string): string[] {
  const source = parse(text, { sourceType: "module", plugins: ["typescript", ...(path.endsWith(".tsx") ? ["jsx" as const] : [])] });
  const violations: string[] = [];
  const renderer = path.replace(/\\/g, "/").startsWith("src/");
  const report = (node: Record<string, unknown>, rule: string) => {
    const loc = node.loc as { start?: { line: number; column: number } } | undefined;
    violations.push(`${path}:${loc?.start?.line ?? 1}:${(loc?.start?.column ?? 0) + 1} ${rule}`);
  };
  const checkModule = (node: Record<string, unknown>, module: string) => {
    if (renderer && (/^(node:|electron(?:\/|$)|@earendil-works\/pi-)/.test(module) || NODE_MODULES.has(module))) report(node, "renderer-process-boundary: use window.xAgent instead of Node/Electron/Pi imports");
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const node = value as Record<string, unknown>;
    if (node.type === "DebuggerStatement") report(node, "no-debugger: production source cannot pause execution");
    const callee = node.callee as { type?: string; name?: string } | undefined;
    if ((node.type === "CallExpression" || node.type === "NewExpression") && callee?.type === "Identifier" && ["eval", "Function"].includes(callee.name ?? "")) report(node, "no-dynamic-code: avoid eval/Function execution");
    if (renderer) {
      let specifier: unknown;
      switch (node.type) {
        case "ImportDeclaration":
        case "ImportExpression":
        case "ExportNamedDeclaration":
        case "ExportAllDeclaration":
        case "TSImportType":
          specifier = node.source;
          break;
        case "TSExternalModuleReference":
          specifier = node.expression;
          break;
        case "CallExpression":
          if (callee?.type === "Identifier" && callee.name === "require") specifier = (node.arguments as unknown[])[0];
          break;
      }
      const name = staticString(specifier as Expression | undefined);
      if (name !== undefined) checkModule(node, name);
    }
    for (const [key, child] of Object.entries(node)) if (!["loc", "comments", "tokens"].includes(key)) visit(child);
  };
  visit(source);
  return violations;
}

/** Keep palette and geometry in the theme sheet. Parse declarations to ignore examples in comments. */
export function lintStyles(path: string, text: string): string[] {
  const violations: string[] = [];
  const theme = path.replace(/\\/g, "/") === "src/styles/themes.css";
  parseCss(text, { from: path }).walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    const value = decl.value.trim();
    const report = (rule: string) => violations.push(`${path}:${decl.source?.start?.line} ${rule}: ${decl.toString()}`);
    if (prop === "font-weight" && !/^(400|500|inherit)$/.test(value)) report("font-weight");
    if (theme) return;
    if (/(?:^|[\s,(])(?:#[\da-f]{3,8}\b|(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\((?!\s*from\s+var\())/i.test(value)) report("theme-color");
    if (/^border(?:-\w+-\w+)?-radius$/.test(prop) && !/^(?:0|50%|inherit|var\(--radius-[\w-]+\))$/.test(value)) report("theme-radius");
    if (prop === "box-shadow" && value !== "none" && !value.includes("var(--")) report("theme-shadow");
  });
  return violations;
}

/** Check production sources and styles. Tests may intentionally contain prohibited syntax. */
export function lintProject(root: string): string[] {
  const violations: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith(".css")) violations.push(...lintStyles(relative(root, path), readFileSync(path, "utf8")));
      else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)) violations.push(...lintSource(relative(root, path), readFileSync(path, "utf8")));
    }
  };
  for (const directory of ["electron", "shared", "src"]) visit(join(root, directory));
  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = lintProject(process.cwd());
  if (violations.length) { console.error(violations.join("\n")); process.exitCode = 1; }
  else console.log("lint: AST safety and process-boundary rules passed");
}
