const sessionSchema = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const objectSchema = { type: "object", additionalProperties: true } as const

export const OMO_RPC = {
  id: "opencode-tldr",
  methods: {
    status: { input: sessionSchema, output: objectSchema },
    tasks: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, status: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    task: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, taskID: { type: "string" } },
        required: ["sessionID", "taskID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    plan: { input: sessionSchema, output: objectSchema },
    boulder: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, planID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    mode: { input: sessionSchema, output: objectSchema },
    events: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, since: { type: "string" }, limit: { type: "number" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    planDetail: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, planID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    ledger: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, planID: { type: "string" }, itemID: { type: "string" }, limit: { type: "number" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    artifacts: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          planID: { type: "string" },
          itemID: { type: "string" },
          taskID: { type: "string" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
    teams: { input: sessionSchema, output: objectSchema },
    team: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, teamRunID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: objectSchema,
    },
  },
  events: { changed: { input: objectSchema, output: objectSchema } },
} as const

export type OmoRpcDefinition = typeof OMO_RPC
