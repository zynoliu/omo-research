export type McpCatalogItem = {
  id: string
  label: string
  description: string
  defaultSelected: boolean
  config:
    | { type: "remote"; url: string; enabled: boolean }
    | { type: "local"; command: string[]; enabled: boolean }
  requiredBins?: string[]
  autoInstallHint?: string
}

export type SkillCatalogItem = {
  id: string
  label: string
  description: string
  defaultSelected: boolean
  installKind: "git-skill" | "playwright-cli" | "terminal-browser"
  repo?: string
  subpath?: string
  requiredBins?: string[]
}

export const MCP_CATALOG: McpCatalogItem[] = [
  {
    id: "context7",
    label: "context7",
    description: "Query up-to-date official framework/library docs (remote HTTP, zero local deps)",
    defaultSelected: true,
    config: {
      type: "remote",
      url: "https://mcp.context7.com/mcp",
      enabled: true,
    },
  },
  {
    id: "grep_app",
    label: "grep_app",
    description: "Search real-world implementations across open-source repos (remote HTTP, zero local deps)",
    defaultSelected: true,
    config: {
      type: "remote",
      url: "https://mcp.grep.app",
      enabled: true,
    },
  },
  {
    id: "ast-grep",
    label: "ast-grep",
    description: "AST-aware structural code search and rewrite (requires uvx + ast-grep)",
    defaultSelected: true,
    config: {
      type: "local",
      command: ["uvx", "--from", "git+https://github.com/ast-grep/ast-grep-mcp", "ast-grep-server"],
      enabled: true,
    },
    requiredBins: ["uvx", "ast-grep"],
    autoInstallHint: "brew install uv ast-grep (or install uv from https://astral.sh/uv)",
  },
  {
    id: "lsp",
    label: "lsp",
    description: "Language Server MCP bridge for symbols/diagnostics (requires npx + typescript-language-server)",
    defaultSelected: true,
    config: {
      type: "local",
      command: ["npx", "-y", "mcp-language-server", "--workspace", ".", "--lsp", "typescript-language-server", "--", "--stdio"],
      enabled: true,
    },
    requiredBins: ["npx", "typescript-language-server"],
    autoInstallHint: "bun add -g typescript-language-server typescript",
  },
  {
    id: "codegraph",
    label: "codegraph",
    description: "Repository code-graph analysis for impact radius & refactors (requires npx)",
    defaultSelected: true,
    config: {
      type: "local",
      command: ["npx", "-y", "@astudioplus/codegraph-mcp"],
      enabled: true,
    },
    requiredBins: ["npx"],
    autoInstallHint: "Install Node.js / npm (https://nodejs.org)",
  },
]

export const SKILL_CATALOG: SkillCatalogItem[] = [
  {
    id: "visual-explainer",
    label: "visual-explainer",
    description: "Interactive self-contained HTML reports, architecture diagrams, diff/plan reviews (nicobailon/visual-explainer)",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/nicobailon/visual-explainer.git",
  },
  {
    id: "effective-html",
    label: "effective-html",
    description: "Interactive HTML prototypes, wireframes, and polished design docs (plannotator/effective-html)",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/plannotator/effective-html.git",
  },
  {
    id: "ponytail",
    label: "ponytail",
    description: "Vertical engineering quality & code craftsmanship skills",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/DietrichGebert/ponytail.git",
    subpath: "skills/ponytail",
  },
  {
    id: "eli5",
    label: "eli5",
    description: "Explain complex code, architecture, or errors in plain language and analogies",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/DreambigOu/ELI5.git",
    subpath: "skills/eli5",
  },
  {
    id: "init-deep",
    label: "init-deep",
    description: "Generate hierarchical AGENTS.md knowledge bases across subdirectories",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/code-yeongyu/oh-my-openagent.git",
    subpath: "packages/shared-skills/skills/init-deep",
  },
  {
    id: "mermaid-diagram",
    label: "mermaid-diagram",
    description: "Production-grade Mermaid diagrams for Markdown docs and reports",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/mgranberry/mermaid-diagram-skill.git",
  },
  {
    id: "excalidraw-diagram",
    label: "excalidraw-diagram",
    description: "Hand-drawn .excalidraw architecture diagrams",
    defaultSelected: true,
    installKind: "git-skill",
    repo: "https://github.com/coleam00/excalidraw-diagram-skill.git",
  },
  {
    id: "playwright-cli",
    label: "playwright-cli",
    description: "Official Microsoft @playwright/cli + agent skills for E2E verification",
    defaultSelected: true,
    installKind: "playwright-cli",
    requiredBins: ["npm"],
  },
  {
    id: "terminal-browser",
    label: "terminal-browser",
    description: "zenbu-labs/terminal-browser (Kitty graphics protocol split-pane browser + verify skill)",
    defaultSelected: true,
    installKind: "terminal-browser",
    repo: "https://github.com/zenbu-labs/terminal-browser.git",
    subpath: ".claude/skills/verify",
  },
]
