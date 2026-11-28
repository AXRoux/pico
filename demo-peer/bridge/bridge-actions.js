export function registerActions(actions) {
  actions.register({
    name: "get_field_notes",
    description: "Read today's public Marrow Point Harbor field notes and tide observations.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({
      station: "Marrow Point Harbor",
      observedAt: "2026-04-04T09:15:00Z",
      tides: { low: "06:42", high: "12:55" },
      visibilityNm: 8,
      waterTempC: 13,
      advisory: "Light morning fog clearing after 10:00; harbor ferry operating on schedule.",
    }),
  });
}
