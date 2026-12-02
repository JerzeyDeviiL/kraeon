// OpenAPI 3 spec for /api/v1 — served at /api/v1/openapi.json and rendered
// in Settings > API.
export const openapiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Kraeon API',
    version: '1.0.0',
    description:
      'Local-first API. Authenticate with `Authorization: Bearer krn_...` (tokens are created in Settings → API). Base URL is your Kraeon server (http://localhost:PORT or the Team-mode LAN URL). Rate limit: 120 requests/minute per token.',
  },
  servers: [{ url: '/api/v1' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'krn_*' },
    },
    schemas: {
      Guide: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          workspace_id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: ['draft', 'published'] },
          visibility: { type: 'string', enum: ['private', 'workspace', 'public'] },
          share_token: { type: 'string', nullable: true },
          created_at: { type: 'string' },
          updated_at: { type: 'string' },
        },
      },
      Step: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          guide_id: { type: 'string' },
          position: { type: 'integer' },
          parent_step_id: { type: 'string', nullable: true },
          branch_key: { type: 'string', nullable: true },
          kind: { type: 'string' },
          title: { type: 'string' },
          body_html: { type: 'string' },
          image_id: { type: 'string', nullable: true },
          url: { type: 'string', nullable: true },
          updated_at: { type: 'string' },
        },
      },
      Error: { type: 'object', properties: { error: { type: 'string' } } },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/openapi.json': { get: { summary: 'This spec', security: [], responses: { '200': { description: 'OpenAPI JSON' } } } },
    '/workspaces': {
      get: {
        summary: 'List workspaces visible to the token',
        responses: { '200': { description: 'OK' } },
      },
    },
    '/guides': {
      get: {
        summary: 'List guides',
        parameters: [{ name: 'workspace_id', in: 'query', schema: { type: 'string' } }],
        responses: { '200': { description: 'OK' } },
      },
      post: {
        summary: 'Create a guide (write scope)',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['workspace_id', 'title'],
                properties: { workspace_id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } },
              },
            },
          },
        },
        responses: { '201': { description: 'Created' }, '403': { description: 'Read-only token' } },
      },
    },
    '/guides/{id}': {
      get: {
        summary: 'Get a guide (JSON), or rendered markdown/html via ?format=',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'markdown', 'html'] } },
        ],
        responses: { '200': { description: 'OK' }, '404': { description: 'Not found' } },
      },
      patch: {
        summary: 'Update a guide (write scope)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'OK' } },
      },
      delete: {
        summary: 'Delete a guide (write scope)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'OK' } },
      },
    },
    '/guides/{id}/steps': {
      get: { summary: 'List steps', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'OK' } } },
      post: { summary: 'Create a step (write scope)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '201': { description: 'Created' } } },
    },
    '/steps/{id}': {
      patch: { summary: 'Update a step (write scope)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'OK' } } },
      delete: { summary: 'Delete a step (write scope)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'OK' } } },
    },
  },
} as const;
