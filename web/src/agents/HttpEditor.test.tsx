import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18n from "../i18n";
import type { BlockDef, GraphNode, HttpConfig } from "../api/client";
import { HttpEditor } from "./HttpEditor";
import { addBlock, outputsOf } from "./graph";
import { apiInputs, manualValues } from "../pages/AgentRuns";
import { connectionBody, demoConnection } from "../pages/Connections";

const httpDef: BlockDef = { type: "http_request", kinds: ["cds"], label: "API call", ports: ["success", "no_result", "failed"], outputs: [], aiCapable: false };
const cfg: HttpConfig = {
  connectionId: "c1",
  method: "GET",
  path: "/availability",
  query: [{ name: "date", source: "input", field: "date" }],
  body: [],
  response: [{ name: "slots", path: "slots", type: "list" }],
  noResultWhenEmpty: "slots",
};

describe("API call block in the editor", () => {
  it("a new block starts as GET with no fields; its outputs are status, ok and the mapped response", () => {
    const { graph, id } = addBlock({ nodes: [], edges: [] }, httpDef);
    const node = graph.nodes.find((n) => n.id === id)!;
    expect(node.http).toMatchObject({ method: "GET", query: [], response: [] });
    const withResponse: GraphNode = { ...node, http: cfg };
    expect(outputsOf(withResponse, new Map()).map((o) => o.name)).toEqual(["status", "ok", "slots"]);
  });

  it("edits the request and response; switching to POST shows the body", async () => {
    await i18n.changeLanguage("en");
    const onChange = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <HttpEditor http={cfg} upstream={[]} defs={new Map()} connections={[{ id: "c1", name: "Demo clinic API", status: "active" } as never]} onChange={onChange} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("option", { name: "Demo clinic API" })).toBeInTheDocument();
    expect(screen.queryByText("JSON body")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add output/ }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ response: [...cfg.response, { name: "", path: "", type: "string" }] }));
    rerender(
      <MemoryRouter>
        <HttpEditor http={{ ...cfg, method: "POST" }} upstream={[]} defs={new Map()} connections={[]} onChange={onChange} />
      </MemoryRouter>,
    );
    expect(screen.getByText("JSON body")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Connections" })).toHaveAttribute("href", "/connections");
  });

  it("Test runs send the inputs the API calls ask for, as text", () => {
    const only = ["clinicalNote", "patientId", "date"];
    expect(apiInputs(only)).toEqual(["patientId", "date"]);
    expect(manualValues({ patientId: " 123456789 ", date: "2026-12-08", clinicalNote: "" }, only)).toEqual({ patientId: "123456789", date: "2026-12-08" });
  });
});

describe("Connections form", () => {
  it("the demo connection points at this Studio's demo API", () => {
    expect(demoConnection("https://ast.medilis.ai")).toMatchObject({ baseUrl: "https://ast.medilis.ai/api", authType: "api_key", authName: "X-Api-Key", secret: "demo-key" });
  });

  it("sends the credential only when one is typed (editing keeps the stored one)", () => {
    const base = { ...demoConnection("https://x.example"), id: "c1", secret: "", hasSecret: true, headers: [{ key: "X-Site", value: "tlv" }, { key: " ", value: "ignored" }] };
    const body = connectionBody(base);
    expect(body).not.toHaveProperty("secret");
    expect(body.headers).toEqual({ "X-Site": "tlv" });
    expect(connectionBody({ ...base, secret: "new" })).toHaveProperty("secret", "new");
  });
});
