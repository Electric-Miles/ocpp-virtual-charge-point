import { FastifyReply, FastifyRequest } from "fastify";
import {
  authorizeSession,
  cancelSession,
  commitSession,
  errorBody,
  getTerminal,
  listTerminals,
  listTerminalsPage,
  PAYTER_DEFAULT_PAGE_LIMIT,
  PAYTER_MAX_PAGE_LIMIT,
  terminalBody,
  selectUiItem,
  setCommitMode,
  setOnline,
  showUi,
  simulateTap,
  startSession,
  stopSession,
} from "../payter/payterStore";
import {
  PayterCommitModeRequestSchema,
  PayterOnlineRequestSchema,
  PayterSelectRequestSchema,
  PayterTapRequestSchema,
} from "../schema";

// --- Raw endpoints mimicking Payter's own terminal API. These are what
// backendEM's PayterClient calls directly (PAYTER_BASE_URL pointed at this
// app), so they keep Payter's own path shapes and unwrapped response bodies,
// and are registered without JWT auth to match. ---

export const payterStart = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Querystring: { authorizedAmount?: string; callbackUrl?: string; qr?: string };
  }>,
  reply: FastifyReply,
) => {
  const { serial } = request.params;
  const { authorizedAmount, callbackUrl, qr } = request.query;

  startSession(serial, {
    authorizedAmount: Number(authorizedAmount ?? 0),
    callbackUrl: callbackUrl ?? "",
    qr: qr ?? "",
  });

  return reply.send({});
};

export const payterAuthorize = async (
  request: FastifyRequest<{ Params: { serial: string } }>,
  reply: FastifyReply,
) => {
  return reply.send(authorizeSession(request.params.serial));
};

export const payterCommit = async (
  request: FastifyRequest<{
    Params: { serial: string; sessionId: string };
    Querystring: { commitAmount?: string };
  }>,
  reply: FastifyReply,
) => {
  const { serial, sessionId } = request.params;
  const commitAmount = Number(request.query.commitAmount ?? 0);

  const { statusCode, body } = commitSession(serial, sessionId, commitAmount);
  return reply.code(statusCode).send(body);
};

export const payterGetStatus = async (
  request: FastifyRequest<{ Params: { serial: string } }>,
  reply: FastifyReply,
) => {
  const terminal = getTerminal(request.params.serial);
  return reply.send(terminalBody(terminal));
};

/** Parses a non-negative integer query param; undefined/empty gives the fallback, junk gives null. */
function parseCount(value: string | undefined, fallback: number): number | null {
  if (value === undefined || value === "") return fallback;
  return /^\d+$/.test(value) ? Number(value) : null;
}

/**
 * GET /terminals?limit=&offset= - Payter's paged terminal listing. Body is a
 * bare JSON array of Terminal objects; the full count goes in X-Total-Count.
 * A page shorter than `limit` is the last one, which is how backendEM's
 * PayterClient::listTerminals() knows to stop (it never sees the header).
 */
export const payterListTerminals = async (
  request: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>,
  reply: FastifyReply,
) => {
  const limit = parseCount(request.query.limit, PAYTER_DEFAULT_PAGE_LIMIT);
  const offset = parseCount(request.query.offset, 0);

  if (limit === null || limit < 1 || limit > PAYTER_MAX_PAGE_LIMIT) {
    return reply
      .code(400)
      .send(errorBody(400, "Bad Request", `limit must be between 1 and ${PAYTER_MAX_PAGE_LIMIT}`));
  }
  if (offset === null) {
    return reply
      .code(400)
      .send(errorBody(400, "Bad Request", "offset must be a non-negative integer"));
  }

  const page = listTerminalsPage(limit, offset);
  return reply
    .header("X-Total-Count", String(page.total))
    .header("Access-Control-Expose-Headers", "X-Total-Count")
    .send(page.terminals.map(terminalBody));
};

export const payterStop = async (
  request: FastifyRequest<{ Params: { terminalId: string } }>,
  reply: FastifyReply,
) => {
  return reply.send(stopSession(request.params.terminalId));
};

export const payterCancel = async (
  request: FastifyRequest<{ Params: { terminalId: string; sessionId: string } }>,
  reply: FastifyReply,
) => {
  const { terminalId, sessionId } = request.params;
  return reply.send(cancelSession(terminalId, sessionId));
};

export const payterUi = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Querystring: { callbackUrl?: string };
    Body: { id?: string; type?: string; properties?: Record<string, unknown> };
  }>,
  reply: FastifyReply,
) => {
  const { serial } = request.params;
  const body = request.body ?? {};

  showUi(serial, {
    id: body.id ?? "",
    properties: { ...body.properties, type: body.properties?.type ?? body.type },
    callbackUrl: request.query.callbackUrl ?? "",
  });

  return reply.send({});
};

// --- Admin endpoints for the control.html Payter tab. JWT-protected like the
// rest of /api/vcp/, unlike the raw endpoints above. ---

export const listPayterTerminals = async (
  _request: FastifyRequest,
  reply: FastifyReply,
) => {
  return reply.send({ status: "success", data: listTerminals() });
};

export const tapPayterCard = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Body: PayterTapRequestSchema;
  }>,
  reply: FastifyReply,
) => {
  const { serial } = request.params;
  const { approved, maskedPan, authorizeFails } = request.body;

  try {
    const session = await simulateTap(serial, {
      approved,
      maskedPan,
      authorizeFails,
    });
    return reply.send({ status: "success", data: session });
  } catch (e) {
    return reply.send({ status: "error", message: (e as Error).message });
  }
};

export const setPayterTerminalOnline = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Body: PayterOnlineRequestSchema;
  }>,
  reply: FastifyReply,
) => {
  const { serial } = request.params;
  const terminal = setOnline(serial, request.body.online);
  return reply.send({ status: "success", data: terminal });
};

export const setPayterCommitMode = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Body: PayterCommitModeRequestSchema;
  }>,
  reply: FastifyReply,
) => {
  const { serial } = request.params;
  const terminal = setCommitMode(serial, request.body.commitMode);
  return reply.send({ status: "success", data: terminal });
};

export const selectPayterUiItem = async (
  request: FastifyRequest<{
    Params: { serial: string };
    Body: PayterSelectRequestSchema;
  }>,
  reply: FastifyReply,
) => {
  try {
    const ui = await selectUiItem(request.params.serial, request.body.key);
    return reply.send({ status: "success", data: ui });
  } catch (e) {
    return reply.send({ status: "error", message: (e as Error).message });
  }
};
