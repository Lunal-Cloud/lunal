import { modelsForKey } from './model-list.js'
import type { AgentDefinition } from './types.js'
import { codexLoginLimits, copilotLimits, planLoginLimits } from './limits.js'
import {
  codexLogin,
  geminiLogin,
  isCodexLogin,
  isKimiLogin,
  kimiLogin,
  verifyKimiLogin,
  isGeminiLogin,
  loginHint,
  opencodePlans,
  piPlans,
  verifyCodexLogin,
  verifyGeminiLogin,
} from './logins.js'
import { chatgptCodexModels, planChatgptModels, providerModels } from './models.js'
import { verifyAnthropicKey, verifyByRequest, verifyShape } from './verify.js'
import { ProviderError } from '../sandbox/types.js'

/*
 * The agents besides Claude Code. Each signs in with a key the user pastes;
 * where a provider lets us, the key is checked with a cheap read, otherwise
 * just its shape.
 */

/** Where a key's provider lists what it can use (an OpenAI-style `GET /models`), with the key. */
const LISTS = {
  anthropic: (key: string) => ({ listUrl: 'https://api.anthropic.com/v1/models?limit=1000', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }),
  openai: (key: string) => ({ listUrl: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${key}` } }),
  // OpenRouter's models are the same for every key: the registry's are used as they are.
  openrouter: () => ({}),
}

/** An agent that takes "provider/model" (OpenCode, Pi): the models of the key's provider, so named. */
const prefixedModels = (provider: string, key: string) =>
  provider in LISTS ? providerModels(provider, { prefix: `${provider}/`, ...LISTS[provider as keyof typeof LISTS](key) }) : Promise.resolve(null)
const npm = (pkg: string) => `npm install -g --no-fund --no-audit --loglevel=error ${pkg}`
const key = (label: string, placeholder: string, help?: string) => ({ key: 'apiKey', label, secret: true, required: true, placeholder, help })

/** Signing in with a plan through Lunal's CLI (cli/), which makes a login of the agent's own for Lunal and prints it. */
const planLogin = (agent: string, label: string, fieldLabel: string, placeholder: string) => ({
  label,
  command: `lunal-cli login ${agent}`,
  field: {
    key: 'apiKey',
    label: fieldLabel,
    secret: true,
    required: true,
    long: true,
    placeholder,
    help: 'The line it prints (it’s copied to your clipboard too). Lunal keeps it signed in as the agent refreshes it.',
  },
})

export const codex: AgentDefinition = {
  info: {
    id: 'codex',
    name: 'Codex',
    description: 'OpenAI’s coding agent. Use your ChatGPT plan or an OpenAI API key.',
    website: 'https://developers.openai.com/codex',
    keysUrl: 'https://platform.openai.com/api-keys',
    fields: [key('API key', 'sk-…')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    subscription: planLogin('codex', 'ChatGPT plan', 'Codex login', '{"auth_mode":"chatgpt","tokens":{…}}'),
  },
  runtime: {
    kind: 'codex',
    command: 'codex',
    install: npm('@openai/codex'),
    env: (c): Record<string, string> => (isCodexLogin(c.apiKey) ? {} : { OPENAI_API_KEY: c.apiKey! }),
    login: codexLogin,
  },
  hint: loginHint,
  verify: (c) =>
    isCodexLogin(c.apiKey)
      ? verifyCodexLogin(c.apiKey!)
      : verifyByRequest('codex', 'https://api.openai.com/v1/models', { authorization: `Bearer ${c.apiKey}` }),
  // A ChatGPT sign-in's limits; API keys have none.
  limits: (c) => (isCodexLogin(c.apiKey) ? codexLoginLimits(c.apiKey!) : Promise.resolve(null)),
  models: (c) => {
    if (!isCodexLogin(c.apiKey)) return providerModels('openai', LISTS.openai(c.apiKey!))
    const tokens = (JSON.parse(c.apiKey!) as { tokens: { access_token?: string; account_id?: string } }).tokens
    return tokens.access_token ? chatgptCodexModels(tokens.access_token, tokens.account_id) : Promise.resolve(null)
  },
}

const OPENCODE_PROVIDERS = {
  anthropic: { label: 'Anthropic', env: 'ANTHROPIC_API_KEY', keysUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', keysUrl: 'https://platform.openai.com/api-keys' },
  openrouter: { label: 'OpenRouter', env: 'OPENROUTER_API_KEY', keysUrl: 'https://openrouter.ai/settings/keys' },
  // OpenCode's own: the Go subscription and Zen (pay as you go). One console key for both.
  'opencode-go': { label: 'OpenCode Go', env: 'OPENCODE_API_KEY', keysUrl: 'https://opencode.ai/auth' },
  opencode: { label: 'OpenCode Zen', env: 'OPENCODE_API_KEY', keysUrl: 'https://opencode.ai/auth' },
  // Any endpoint that speaks OpenAI's API (a self-hosted model, a gateway), at the base URL given.
  custom: { label: 'OpenAI-compatible', env: 'LUNAL_CUSTOM_API_KEY', keysUrl: undefined },
} as const
type OpenCodeProvider = keyof typeof OPENCODE_PROVIDERS

/** Where each of OpenCode's own providers lists its models: a request there checks the key. */
const OPENCODE_MODELS_URL: Partial<Record<OpenCodeProvider, string>> = {
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1/models',
  opencode: 'https://opencode.ai/zen/v1/models',
}

/** An OpenAI-compatible endpoint's base URL: http(s), with a host. */
const verifyCustomEndpoint = async (baseUrl: string | undefined) => {
  let url: URL | undefined
  try {
    url = baseUrl ? new URL(baseUrl) : undefined
  } catch {
    // Reported below.
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    throw new ProviderError('auth', 'Give the endpoint’s base URL, like https://api.example.com/v1.', 'opencode')
  }
}

export const opencode: AgentDefinition = {
  info: {
    id: 'opencode',
    name: 'OpenCode',
    description: 'The open-source coding agent, on OpenCode Go or Zen, your ChatGPT or Copilot plan, or the model provider you pick.',
    website: 'https://opencode.ai',
    keysUrl: 'https://openrouter.ai/settings/keys',
    fields: [
      {
        key: 'provider',
        label: 'Provider',
        secret: false,
        required: true,
        options: Object.entries(OPENCODE_PROVIDERS).map(([value, provider]) => ({ value, label: provider.label, keysUrl: provider.keysUrl })),
      },
      key('API key', 'Your provider’s key', 'For OpenCode Go or Zen, the key from opencode.ai/auth.'),
      {
        key: 'baseUrl',
        label: 'Base URL',
        secret: false,
        required: false,
        placeholder: 'https://api.example.com/v1',
        help: 'Where its OpenAI-style API is: the part before /chat/completions.',
        showWhen: { field: 'provider', values: ['custom'] },
      },
      {
        key: 'model',
        label: 'Model',
        secret: false,
        required: false,
        placeholder: 'llama-3.3-70b',
        help: 'Its models are read from /models in the sandbox. Name one here if the endpoint doesn’t list them.',
        showWhen: { field: 'provider', values: ['custom'] },
      },
    ],
    primaryField: 'apiKey',
    modelPlaceholder: 'provider/model',
    models: [],
    efforts: [],
    commands: [
      { name: 'init', description: 'Write an AGENTS.md for this repo' },
      { name: 'review', description: 'Review the changes' },
    ],
    subscription: planLogin('opencode', 'ChatGPT or Copilot plan', 'OpenCode login', '{"openai":{"type":"oauth",…}}'),
  },
  runtime: {
    kind: 'opencode',
    command: 'opencode',
    install: npm('opencode-ai'),
    env: (c): Record<string, string> => {
      if (opencodePlans.isLogin(c.apiKey)) return {}
      const provider = (c.provider as OpenCodeProvider) in OPENCODE_PROVIDERS ? (c.provider as OpenCodeProvider) : 'openrouter'
      // The daemon adds it to OpenCode's config, with the models the endpoint lists.
      const custom = provider === 'custom' ? { LUNAL_CUSTOM_BASE_URL: c.baseUrl ?? '', ...(c.model && { LUNAL_CUSTOM_MODEL: c.model }) } : {}
      // The daemon offers only this provider's models: an OpenCode key also lists Zen's
      // paid models to a Go subscriber, and those would bill Zen credits.
      return { [OPENCODE_PROVIDERS[provider].env]: c.apiKey!, LUNAL_OPENCODE_PROVIDER: provider, ...custom }
    },
    login: opencodePlans.login,
  },
  hint: loginHint,
  verify: (c) => {
    if (opencodePlans.isLogin(c.apiKey)) return opencodePlans.verify(c.apiKey!)
    if (c.provider === 'anthropic') return verifyAnthropicKey('opencode', c.apiKey!)
    // Not called from here: it may be on the user's own network. The sandbox reaches it.
    if (c.provider === 'custom') return verifyCustomEndpoint(c.baseUrl)
    const own = OPENCODE_MODELS_URL[c.provider as OpenCodeProvider]
    if (own) return verifyByRequest('opencode', own, { authorization: `Bearer ${c.apiKey}` })
    if (c.provider === 'openai') return verifyByRequest('opencode', 'https://api.openai.com/v1/models', { authorization: `Bearer ${c.apiKey}` })
    return verifyByRequest('opencode', 'https://openrouter.ai/api/v1/key', { authorization: `Bearer ${c.apiKey}` })
  },
  // A ChatGPT or Copilot sign-in's limits. OpenCode Go and Zen have no endpoint for theirs.
  limits: (c) => (opencodePlans.isLogin(c.apiKey) ? planLoginLimits(c.apiKey!) : Promise.resolve(null)),
  // ChatGPT can list its models before OpenCode starts.
  models: (c) => {
    if (opencodePlans.isLogin(c.apiKey)) return planChatgptModels(c.apiKey!, 'openai')
    const provider = (c.provider as OpenCodeProvider) in OPENCODE_PROVIDERS ? (c.provider as OpenCodeProvider) : 'openrouter'
    // An OpenAI-compatible endpoint's models are read in the sandbox; the one named, until then.
    if (provider === 'custom') return Promise.resolve(c.model ? [{ id: `custom/${c.model}`, label: c.model }] : null)
    const own = OPENCODE_MODELS_URL[provider]
    // Go and Zen: what the key lists, named from the registry where it knows them.
    if (own) return providerModels(provider, { prefix: `${provider}/`, listUrl: own, headers: { authorization: `Bearer ${c.apiKey}` }, keepUnknown: true })
    return prefixedModels(provider, c.apiKey!)
  },
}

export const gemini: AgentDefinition = {
  info: {
    id: 'gemini',
    name: 'Gemini',
    description: 'Google’s coding agent. Use your Google account or a Gemini API key.',
    website: 'https://github.com/google-gemini/gemini-cli',
    keysUrl: 'https://aistudio.google.com/apikey',
    fields: [key('API key', 'AIza…')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
    subscription: planLogin('gemini', 'Google account', 'Gemini login', '{"access_token":"…","refresh_token":"…"}'),
  },
  runtime: {
    kind: 'gemini',
    command: 'gemini',
    install: npm('@google/gemini-cli'),
    env: (c): Record<string, string> => (isGeminiLogin(c.apiKey) ? {} : { GEMINI_API_KEY: c.apiKey! }),
    login: geminiLogin,
  },
  hint: loginHint,
  verify: (c) =>
    isGeminiLogin(c.apiKey)
      ? verifyGeminiLogin(c.apiKey!)
      : verifyByRequest('gemini', `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${encodeURIComponent(c.apiKey!)}`),
  // A Google sign-in's models come from the agent's first run.
  models: (c) =>
    isGeminiLogin(c.apiKey)
      ? Promise.resolve(null)
      : modelsForKey('gemini', `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${encodeURIComponent(c.apiKey!)}`),
}

const DASHSCOPE = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'

export const qwen: AgentDefinition = {
  info: {
    id: 'qwen',
    name: 'Qwen Code',
    description: 'Alibaba’s coding agent. Use a Model Studio (DashScope) API key.',
    website: 'https://github.com/QwenLM/qwen-code',
    keysUrl: 'https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key',
    fields: [key('API key', 'sk-…')],
    primaryField: 'apiKey',
    modelPlaceholder: 'qwen3-coder-plus',
    models: [{ id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' }],
    efforts: [],
  },
  runtime: {
    kind: 'qwen',
    command: 'qwen',
    install: npm('@qwen-code/qwen-code'),
    env: (c) => ({ OPENAI_API_KEY: c.apiKey!, DASHSCOPE_API_KEY: c.apiKey!, OPENAI_BASE_URL: DASHSCOPE, OPENAI_MODEL: 'qwen3-coder-plus' }),
  },
  verify: (c) => verifyByRequest('qwen', `${DASHSCOPE}/models`, { authorization: `Bearer ${c.apiKey}` }),
  models: (c) => modelsForKey('qwen', `${DASHSCOPE}/models`, { authorization: `Bearer ${c.apiKey}` }),
}

export const copilot: AgentDefinition = {
  info: {
    id: 'copilot',
    name: 'GitHub Copilot',
    description: 'GitHub’s coding agent, on your Copilot plan. Sign in with GitHub, or use a fine-grained token with the Copilot Requests permission.',
    website: 'https://github.com/features/copilot/cli',
    keysUrl: 'https://github.com/settings/personal-access-tokens/new',
    fields: [key('Token', 'github_pat_…', 'A fine-grained token owned by your account, with the “Copilot Requests” permission. Classic tokens (ghp_) don’t work.')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
    // A GitHub CLI sign-in's token: it doesn't expire, so there's nothing to refresh.
    subscription: {
      label: 'GitHub sign-in',
      command: 'lunal-cli login copilot',
      field: { ...key('Token', 'gho_…'), help: 'The token it prints (it’s copied to your clipboard too). A sign-in of its own for Lunal, made with the GitHub CLI.' },
    },
  },
  runtime: { kind: 'copilot', command: 'copilot', install: npm('@github/copilot'), env: (c) => ({ COPILOT_GITHUB_TOKEN: c.apiKey! }) },
  limits: (c) => copilotLimits(c.apiKey!),
  verify: (c) => verifyShape('copilot', c.apiKey!, /^(github_pat_\w{20,}|gho_\w{20,})$/, 'a GitHub sign-in token (gho_…) or a fine-grained token (github_pat_…)'),
}

export const cursor: AgentDefinition = {
  info: {
    id: 'cursor',
    name: 'Grok Build (Cursor)',
    description: 'Cursor’s agent from the terminal, on your Cursor plan. Use a Cursor API key.',
    website: 'https://cursor.com/cli',
    keysUrl: 'https://cursor.com/dashboard?tab=integrations',
    fields: [key('API key', 'Your Cursor API key')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
  },
  // Its SDK runs the agent itself (no CLI); the daemon loads it from the global npm packages.
  runtime: {
    kind: 'cursor',
    command: 'node',
    installed: 'test -f "$(npm root -g)/@cursor/sdk/package.json"',
    install: 'npm install -g --no-fund --no-audit --loglevel=error @cursor/sdk',
    env: (c) => ({ CURSOR_API_KEY: c.apiKey! }),
  },
  verify: (c) => verifyShape('cursor', c.apiKey!, /^\S{20,}$/, 'a Cursor API key'),
}

const GOOSE_PROVIDERS = {
  anthropic: { label: 'Anthropic', env: 'ANTHROPIC_API_KEY', model: 'claude-sonnet-4-5', keysUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY', model: 'gpt-5', keysUrl: 'https://platform.openai.com/api-keys' },
  openrouter: { label: 'OpenRouter', env: 'OPENROUTER_API_KEY', model: 'anthropic/claude-sonnet-4.5', keysUrl: 'https://openrouter.ai/settings/keys' },
} as const
type GooseProvider = keyof typeof GOOSE_PROVIDERS

export const goose: AgentDefinition = {
  info: {
    id: 'goose',
    name: 'Goose',
    description: 'Block’s open-source agent, on the model provider you pick.',
    website: 'https://block.github.io/goose',
    keysUrl: 'https://openrouter.ai/settings/keys',
    fields: [
      {
        key: 'provider',
        label: 'Provider',
        secret: false,
        required: true,
        options: Object.entries(GOOSE_PROVIDERS).map(([value, provider]) => ({ value, label: provider.label, keysUrl: provider.keysUrl })),
      },
      key('API key', 'Your provider’s key'),
    ],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
  },
  runtime: {
    kind: 'goose',
    command: 'goose',
    install: 'curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
    env: (c) => {
      const provider = GOOSE_PROVIDERS[(c.provider as GooseProvider) ?? 'openrouter'] ?? GOOSE_PROVIDERS.openrouter
      return { GOOSE_PROVIDER: c.provider ?? 'openrouter', GOOSE_MODEL: provider.model, [provider.env]: c.apiKey! }
    },
  },
  verify: (c) => {
    if (c.provider === 'anthropic') return verifyAnthropicKey('goose', c.apiKey!)
    if (c.provider === 'openai') return verifyByRequest('goose', 'https://api.openai.com/v1/models', { authorization: `Bearer ${c.apiKey}` })
    return verifyByRequest('goose', 'https://openrouter.ai/api/v1/key', { authorization: `Bearer ${c.apiKey}` })
  },
}

/** Kimi Code's own install: its binary in ~/.local/bin, with no shell profile changes. */
const KIMI_INSTALL = 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | KIMI_INSTALL_DIR="$HOME/.local" KIMI_NO_MODIFY_PATH=1 bash'
/** The model an API key runs (Kimi Code takes one, by env). */
const KIMI_API_MODEL = 'kimi-k3.1-pro'

export const kimi: AgentDefinition = {
  info: {
    id: 'kimi',
    name: 'Kimi',
    description: 'Moonshot’s Kimi Code. Use your Kimi membership or a Moonshot API key.',
    website: 'https://www.kimi.com/code',
    keysUrl: 'https://platform.moonshot.ai/console/api-keys',
    fields: [key('API key', 'sk-…', 'A Moonshot platform key: it runs Kimi K3.1 Pro.')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
    subscription: planLogin('kimi', 'Kimi membership', 'Kimi login', '{"kimi-code":{"access_token":…}'),
  },
  runtime: {
    kind: 'kimi',
    command: 'kimi',
    // Kimi Code is version 2 and up; the retired kimi-cli it replaced (also `kimi`) is older.
    installed: 'kimi --version 2>/dev/null | grep -qE "^[2-9]|^[1-9][0-9]"',
    install: KIMI_INSTALL,
    env: (c): Record<string, string> =>
      isKimiLogin(c.apiKey) ? {} : { KIMI_MODEL_NAME: KIMI_API_MODEL, KIMI_MODEL_API_KEY: c.apiKey!, KIMI_MODEL_PROVIDER_TYPE: 'kimi' },
    login: kimiLogin,
  },
  hint: loginHint,
  verify: (c) =>
    // Anything JSON is meant as a login (an API key never is).
    c.apiKey?.trimStart().startsWith('{') ? verifyKimiLogin(c.apiKey) : verifyByRequest('kimi', 'https://api.moonshot.ai/v1/models', { authorization: `Bearer ${c.apiKey}` }),
  // A membership's models come from the agent's first run.
  models: (c) =>
    c.apiKey?.trimStart().startsWith('{') ? Promise.resolve(null) : modelsForKey('kimi', 'https://api.moonshot.ai/v1/models', { authorization: `Bearer ${c.apiKey}` }),
}

export const kiro: AgentDefinition = {
  info: {
    id: 'kiro',
    name: 'Kiro',
    description: 'AWS’s coding agent, on a Kiro Pro plan or above. Use a Kiro API key.',
    website: 'https://kiro.dev/cli',
    keysUrl: 'https://kiro.dev',
    fields: [key('API key', 'ksk_…', 'Made in the Kiro console (Pro, Pro+ and Power plans).')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: [],
  },
  runtime: { kind: 'kiro', command: 'kiro-cli', install: 'curl -fsSL https://cli.kiro.dev/install | bash', env: (c) => ({ KIRO_API_KEY: c.apiKey! }) },
  verify: (c) => verifyShape('kiro', c.apiKey!, /^ksk_\S{10,}$/, 'a Kiro API key (ksk_…)'),
}

const PI_PROVIDERS = {
  anthropic: { label: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY' },
  openrouter: { label: 'OpenRouter', env: 'OPENROUTER_API_KEY' },
} as const
type PiProvider = keyof typeof PI_PROVIDERS

export const pi: AgentDefinition = {
  info: {
    id: 'pi',
    name: 'Pi',
    description: 'A small, open-source coding agent, on your ChatGPT or Copilot plan or the model provider you pick.',
    website: 'https://github.com/badlogic/pi-mono',
    keysUrl: 'https://openrouter.ai/settings/keys',
    fields: [
      {
        key: 'provider',
        label: 'Provider',
        secret: false,
        required: true,
        options: Object.entries(PI_PROVIDERS).map(([value, provider]) => ({ value, label: provider.label })),
      },
      key('API key', 'Your provider’s key'),
    ],
    primaryField: 'apiKey',
    modelPlaceholder: 'provider/model',
    models: [],
    efforts: ['off', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    subscription: planLogin('pi', 'ChatGPT or Copilot plan', 'Pi login', '{"openai-codex":{"type":"oauth",…}}'),
  },
  // Its SDK runs the agent in the daemon, loaded from the global npm packages; the package also has the `pi` command.
  runtime: {
    kind: 'pi',
    command: 'pi',
    install: npm('@mariozechner/pi-coding-agent'),
    env: (c): Record<string, string> =>
      piPlans.isLogin(c.apiKey) ? {} : { [PI_PROVIDERS[(c.provider as PiProvider) ?? 'openrouter']?.env ?? 'OPENROUTER_API_KEY']: c.apiKey! },
    login: piPlans.login,
  },
  hint: loginHint,
  verify: (c) => {
    if (piPlans.isLogin(c.apiKey)) return piPlans.verify(c.apiKey!)
    if (c.provider === 'anthropic') return verifyAnthropicKey('pi', c.apiKey!)
    if (c.provider === 'openai') return verifyByRequest('pi', 'https://api.openai.com/v1/models', { authorization: `Bearer ${c.apiKey}` })
    return verifyByRequest('pi', 'https://openrouter.ai/api/v1/key', { authorization: `Bearer ${c.apiKey}` })
  },
  limits: (c) => (piPlans.isLogin(c.apiKey) ? planLoginLimits(c.apiKey!) : Promise.resolve(null)),
  // ChatGPT can list its models before Pi starts.
  models: (c) => (piPlans.isLogin(c.apiKey) ? planChatgptModels(c.apiKey!, 'openai-codex') : prefixedModels((c.provider as PiProvider) ?? 'openrouter', c.apiKey!)),
}

export const muse: AgentDefinition = {
  info: {
    id: 'muse',
    name: 'Muse Code',
    description: 'Meta’s coding agent. Use a Meta API key.',
    website: 'https://developer.meta.com/ai/products/muse-code/',
    keysUrl: 'https://developer.meta.com/ai/products/muse-code/',
    fields: [key('API key', 'Your Meta API key')],
    primaryField: 'apiKey',
    modelPlaceholder: '',
    models: [],
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  runtime: { kind: 'muse', command: 'muse', install: 'curl -fsSL https://dev.meta.ai/install.sh | bash', env: (c) => ({ META_API_KEY: c.apiKey! }) },
  verify: (c) => verifyShape('muse', c.apiKey!, /^\S{20,}$/, 'a Meta API key'),
}
