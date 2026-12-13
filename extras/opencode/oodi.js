// Installed by oodi skill setup.
export default async () => {
  const { OODI_API_URL, OODI_PANE_ID, OODI_AUTH_TOKEN } = process.env
  if (!OODI_API_URL || !OODI_PANE_ID || !OODI_AUTH_TOKEN) return {}

  const url = OODI_API_URL + "/api/panes/" + OODI_PANE_ID + "/notify"
  const children = new Set()
  const busy = new Set()
  let pending = Promise.resolve()

  return {
    async event({ event: { type, properties: p } }) {
      const sessionID = p?.sessionID ?? p?.info?.id ?? p?.part?.sessionID
      if (!sessionID) return
      if (type === "session.deleted") {
        children.delete(sessionID)
        busy.delete(sessionID)
        return
      }
      if (p.info?.parentID && type.startsWith("session.")) children.add(sessionID)
      if (children.has(sessionID)) return

      // Send only status fields, never prompts or tool output.
      const properties = { sessionID }
      switch (type) {
        case "session.created":
          break
        case "session.status":
          if (p.status.type !== "busy" || busy.has(sessionID)) return
          busy.add(sessionID)
          properties.status = p.status
          break
        case "permission.asked":
          properties.permission = p.permission
          properties.tool = p.tool
          break
        case "message.part.updated": {
          const part = p.part
          if (part.type !== "tool" || !["completed", "error"].includes(part.state.status)) return
          properties.part = { type: "tool", callID: part.callID, state: { status: part.state.status } }
          break
        }
        case "session.error":
          busy.delete(sessionID)
          properties.error = { name: p.error?.name }
          break
        case "session.idle":
          // Errors also emit idle.
          if (!busy.delete(sessionID)) return
          break
        default:
          return
      }

      // The event bus does not wait for plugins. Preserve delivery order.
      pending = pending.then(() => fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + OODI_AUTH_TOKEN,
          "X-Oodi-Agent-Pid": String(process.pid),
        },
        redirect: "error",
        signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ type, properties }),
      })).catch(() => {})
      return pending
    },
  }
}
