import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeLinearIssue, type RawLinearIssue } from "./linear-sanitizer";

function makeIssue(overrides: Partial<RawLinearIssue> = {}): RawLinearIssue {
  return {
    id: "uuid-1",
    identifier: "GUR-1",
    title: "Sample issue",
    description: "",
    priority: 3,
    priorityLabel: "Medium",
    createdAt: "2026-12-20T12:00:00.000Z",
    updatedAt: "2026-12-20T12:00:00.000Z",
    completedAt: null,
    startedAt: null,
    state: {
      id: "state-1",
      name: "Todo",
      type: "unstarted",
      color: "#9eabb5",
    },
    labels: { nodes: [] },
    project: { id: "proj-1", name: "Gurotopia" },
    projectMilestone: { id: "ms-1", name: "Foundation & Roles" },
    ...overrides,
  };
}

describe("sanitizeLinearIssue", () => {
  test("redacts GUR-12-style security/exploit issues completely", () => {
    const raw = makeIssue({
      identifier: "GUR-12",
      title: "Security, anti-exploit, and packet/dialog validation",
      description: `## Goal

Harden Gurotopia against packet floods, spoofed actions/dialogs, and impossible client movement/tile edits.

## Current state

* Client-trusted dialog payloads exist — notably \`include/action/dialog_return/create_blast.cpp\` reads \`id\` straight from client \`hPipe["id"]\` (\`1402\`) without checking inventory.`,
      priority: 2,
      priorityLabel: "High",
      labels: {
        nodes: [{ id: "lbl-1", name: "Improvement", color: "#4ea7fc" }],
      },
    });

    const result = sanitizeLinearIssue(raw);
    assert.notEqual(result, null);
    assert.equal(result?.redacted, true);
    assert.equal(result?.summary, null);
    assert.ok(result?.redactionNote);

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("create_blast"), false);
    assert.equal(serialized.includes("hPipe"), false);
    assert.equal(serialized.includes("1402"), false);
  });

  test("strips >>> Agent notes block and keeps clean public summary", () => {
    const raw = makeIssue({
      identifier: "GUR-2",
      title: "[BUG] Changing skin color does not update other players in the world",
      description: `## Description

When a player changes their skin color from the settings menu while other players are in the same world, the new skin color is only visible to the player who changed it.

## Steps to reproduce

1. Join the same world with two clients.

>>> Agent notes

**GitHub issue:** [https://github.com/gurotopia/Gurotopia/issues/91](<https://github.com/gurotopia/Gurotopia/issues/91>)

### Findings

* include/action/setSkin.cpp sets pPeer->skin_color and calls on::SetClothing.
* **Nomikai** broadcasts OnSetClothing to all players.

>>>`,
      priority: 1,
      priorityLabel: "Urgent",
      state: {
        id: "state-2",
        name: "In Progress",
        type: "started",
        color: "#f2c94c",
      },
      labels: { nodes: [{ id: "lbl-2", name: "Bug", color: "#eb5757" }] },
    });

    const result = sanitizeLinearIssue(raw);
    assert.notEqual(result, null);
    assert.equal(result?.hadPrivateNotesStripped, true);
    assert.equal(result?.redacted, false);
    assert.ok(result?.summary?.includes("When a player changes their skin color"));
    assert.equal(result?.summary?.includes("setSkin.cpp"), false);
    assert.equal(result?.summary?.includes("Nomikai"), false);
    assert.equal(result?.summary?.includes("Steps to reproduce"), false);
  });

  test("skips Design note only boilerplate and empty Agent notes", () => {
    const raw = makeIssue({
      identifier: "GUR-3",
      title: "Role system: Player, Supporter, Super Supporter, Moderator, Developer",
      description: `## Status

Design note only. Do not implement or change game code until requested.

## Planned roles

New accounts/registration default to **Player**. Planned hierarchy includes Supporter, Super Supporter, Moderator, and Developer.

>>> Agent notes

>>>`,
      priority: 2,
      priorityLabel: "High",
      labels: { nodes: [{ id: "lbl-3", name: "Feature", color: "#bb87fc" }] },
    });

    const result = sanitizeLinearIssue(raw);
    assert.notEqual(result, null);
    assert.equal(result?.redacted, false);
    assert.ok(result?.summary?.includes("New accounts/registration default to Player"));
    assert.equal(result?.summary?.includes("Design note only"), false);
    assert.equal(result?.summary?.includes(">>>"), false);
  });

  test("omits issues labeled private or internal", () => {
    const privateIssue = makeIssue({
      identifier: "GUR-99",
      labels: { nodes: [{ id: "lbl-p", name: "Private", color: "#000000" }] },
    });
    const internalIssue = makeIssue({
      identifier: "GUR-100",
      labels: { nodes: [{ id: "lbl-i", name: "internal", color: "#000000" }] },
    });

    assert.equal(sanitizeLinearIssue(privateIssue), null);
    assert.equal(sanitizeLinearIssue(internalIssue), null);
  });

  test("replaces Linear inline issue XML tags with clean identifiers", () => {
    const raw = makeIssue({
      identifier: "GUR-8",
      title: "Implement mod items",
      description: `## Goal

Depends on <issue id="b88c1ae6-c208-4e97-961f-11041763092c" label="GUR-3" href="https://linear.app/gurotopia/issue/GUR-3/role-system" /> role permissions.`,
    });

    const result = sanitizeLinearIssue(raw);
    assert.notEqual(result, null);
    assert.equal(result?.summary, "Depends on GUR-3 role permissions.");
    assert.equal(result?.summary?.includes("<issue"), false);
    assert.equal(result?.summary?.includes("linear.app"), false);
  });
});
