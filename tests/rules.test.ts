import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compare, CrudEngine, CrudPage, CrudPageEvents, CrudConflictError, CrudForbiddenError, CrudNotFoundError, Field, Grid,
  InMemoryStore, OwnRows, Required, ScopeBy, Search, type Deleting, type Listing,
} from "../src/index.js";
import { rejects, user } from "./helpers.js";

class Note {
  id = 0;
  text = "";
  branchId = 0;
  createdBy: string | null = null;
}

@CrudPage("notes", { entity: Note })
@OwnRows
class NoteModel {
  id = 0;
  @Grid() @Field() @Required() text = "";
  @Grid() @Field() branchId = 0;
}

@CrudPage("branch-notes", { entity: Note })
@ScopeBy("branchId", "branch_id")
class BranchNoteModel {
  id = 0;
  @Grid() @Search("contains") @Field() text = "";
  @Grid() @Field() branchId = 0;
}

const all = ["crud:notes:*", "crud:branch-notes:*"];

function app() {
  return new CrudEngine({ store: new InMemoryStore() }).addPages(NoteModel, BranchNoteModel);
}

test("@OwnRows: users see only their rows unless they have crud:{page}:all", async () => {
  const engine = app();
  const a = engine.session({ user: user("a", all) }).page(NoteModel);
  const b = engine.session({ user: user("b", all) }).page(NoteModel);
  const note = await a.create({ text: "mine", branchId: 1 });
  assert.equal((await b.list()).total, 0);
  await rejects(b.get(note.id), CrudNotFoundError);
  const boss = engine.session({ user: user("boss", [...all, "crud:notes:all"]) }).page(NoteModel);
  assert.equal((await boss.list()).total, 1);
});

test("@ScopeBy: rows follow the user's claim values, and new rows must stay inside", async () => {
  const engine = app();
  const seeder = engine.session({ user: user("s", [...all, "crud:branch-notes:all"]) }).page(BranchNoteModel);
  await seeder.create({ text: "b1", branchId: 1 });
  await seeder.create({ text: "b2", branchId: 2 });
  await seeder.create({ text: "b3", branchId: 3 });
  const clerk = engine.session({ user: user("c", all, [], [], { branch_id: ["1,3"] }) }).page(BranchNoteModel);
  assert.deepEqual((await clerk.list()).items.map(n => n.text), ["b1", "b3"]);
  await rejects(clerk.create({ text: "x", branchId: 2 }), CrudForbiddenError);
  const none = engine.session({ user: user("n", all) }).page(BranchNoteModel);
  assert.equal((await none.list()).total, 0, "no claim values: no rows");
});

test("custom row rules apply to every page over the entity", async () => {
  const engine = app().addRowRule(Note, ({ user: u }) => (u.id === "intern" ? compare("text", "startsWith", "public") : null));
  const seeder = engine.session({ user: user("s", [...all, "crud:branch-notes:all"]) }).page(BranchNoteModel);
  await seeder.create({ text: "public notice", branchId: 1 });
  await seeder.create({ text: "secret", branchId: 1 });
  const intern = engine.session({ user: user("intern", all, [], [], { branch_id: ["1"] }) }).page(BranchNoteModel);
  assert.deepEqual((await intern.list()).items.map(n => n.text), ["public notice"]);
});

test("events can filter lists, cancel deletes and add errors; behaviors wrap every call", async () => {
  class Events extends CrudPageEvents<BranchNoteModel> {
    override onListing(e: Listing<BranchNoteModel>) {
      if (e.query.filters?.mine) e.addFilter(compare("text", "eq", "b1"));
      e.acceptFilter("mine");
    }
    override onDeleting(e: Deleting<BranchNoteModel>) {
      if (e.model.text === "keep") e.cancel("This note is kept.");
    }
  }
  const calls: string[] = [];
  const engine = app().addEvents(BranchNoteModel, new Events()).use({
    async around(ctx, next) { calls.push(`${ctx.page}.${ctx.operation}`); return next(); },
  });
  const s = engine.session({ user: user("s", [...all, "crud:branch-notes:all"]) }).page(BranchNoteModel);
  const keep = await s.create({ text: "keep", branchId: 1 });
  await s.create({ text: "b1", branchId: 1 });
  assert.deepEqual((await s.list({ filters: { mine: "1" } })).items.map(n => n.text), ["b1"]);
  await rejects(s.delete(keep.id), CrudConflictError, e => assert.equal(e.message, "This note is kept."));
  assert.deepEqual(calls, ["branch-notes.create", "branch-notes.create", "branch-notes.list", "branch-notes.delete"]);
});
