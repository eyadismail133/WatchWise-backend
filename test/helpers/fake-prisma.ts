/**
 * Small in-memory stand-in for the Prisma delegates the social routers use.
 * It understands just the `where` shapes those routers send (equality, in,
 * notIn, not, gte, OR, compound unique keys and a few relation filters).
 * Anything it does not stub still points at a dead loopback database.
 */
type Row = Record<string, any>;

export interface FakeDb {
  users: Row[];
  follows: Row[];
  watchlistItems: Row[];
  favorites: Row[];
  tasteProfiles: Row[];
  suggestions: Row[];
  notifications: Row[];
  activities: Row[];
  reactions: Row[];
}

export function emptyDb(): FakeDb {
  return { users: [], follows: [], watchlistItems: [], favorites: [], tasteProfiles: [], suggestions: [], notifications: [], activities: [], reactions: [] };
}

const COMPOUND_KEYS: Record<string, string[]> = {
  userId_tmdbId_mediaType: ["userId", "tmdbId", "mediaType"],
  senderId_recipientId_tmdbId_mediaType: ["senderId", "recipientId", "tmdbId", "mediaType"],
  followerId_followingId: ["followerId", "followingId"],
  activityId_userId: ["activityId", "userId"],
};

export function installFakePrisma(prisma: unknown, db: FakeDb) {
  const relations: Record<string, Record<string, (row: Row) => Row | Row[] | null | undefined>> = {
    follows: {
      follower: (r) => db.users.find((u) => u.id === r.followerId),
      following: (r) => db.users.find((u) => u.id === r.followingId),
    },
    watchlistItems: { user: (r) => db.users.find((u) => u.id === r.userId) },
    activities: { user: (r) => db.users.find((u) => u.id === r.userId) },
    suggestions: {
      sender: (r) => db.users.find((u) => u.id === r.senderId),
      recipient: (r) => db.users.find((u) => u.id === r.recipientId),
    },
    notifications: {
      actor: (r) => db.users.find((u) => u.id === r.actorId),
      suggestion: (r) => db.suggestions.find((s) => s.id === r.suggestionId) ?? null,
    },
    users: {
      following: (u) => db.follows.filter((f) => f.followerId === u.id),
      followers: (u) => db.follows.filter((f) => f.followingId === u.id),
    },
  };
  const relationTable: Record<string, keyof FakeDb> = {
    follower: "users", following: "follows", user: "users", sender: "users", recipient: "users", actor: "users", suggestion: "suggestions",
  };

  function matches(table: keyof FakeDb, row: Row, where?: Row): boolean {
    if (!where) return true;
    return Object.entries(where).every(([field, cond]) => {
      if (cond === undefined) return true;
      if (field === "OR") return (cond as Row[]).some((c) => matches(table, row, c));
      if (field === "AND") return (cond as Row[]).every((c) => matches(table, row, c));
      if (COMPOUND_KEYS[field]) return COMPOUND_KEYS[field].every((k) => row[k] === cond[k]);
      const rel = relations[table]?.[field];
      if (rel) {
        const value = rel(row);
        if (Array.isArray(value)) {
          if (cond.some) return value.some((v) => matches("follows", v, cond.some));
          return false;
        }
        // follows.follower / follows.following point at users.
        const target: keyof FakeDb = table === "follows" ? "users" : relationTable[field] ?? "users";
        return !!value && matches(target, value, cond);
      }
      if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
        const v = row[field];
        if ("in" in cond && !cond.in.includes(v)) return false;
        if ("notIn" in cond && cond.notIn.includes(v)) return false;
        if ("not" in cond && v === cond.not) return false;
        if ("gte" in cond && !(v >= cond.gte)) return false;
        if ("lt" in cond && !(v < cond.lt)) return false;
        if ("contains" in cond && !String(v ?? "").toLowerCase().includes(String(cond.contains).toLowerCase())) return false;
        return true;
      }
      return row[field] === cond;
    });
  }

  function project(table: keyof FakeDb, row: Row, select?: Row): Row {
    if (!select) return { ...row };
    const out: Row = {};
    for (const [field, spec] of Object.entries(select)) {
      const rel = relations[table]?.[field];
      if (rel) {
        const value = rel(row);
        const target = relationTable[field] ?? "users";
        out[field] = value == null ? null : Array.isArray(value) ? value : project(target, value as Row, (spec as Row).select);
      } else if (spec) {
        out[field] = row[field];
      }
    }
    return out;
  }

  let nextId = 1000;
  const delegate = (table: keyof FakeDb, defaults: (data: Row) => Row = () => ({})) => {
    const rows = () => db[table];
    const create = (data: Row) => {
      const row = { id: nextId++, createdAt: new Date(), ...defaults(data), ...data };
      rows().push(row);
      return row;
    };
    return {
      findMany: async ({ where, select, take }: Row = {}) => {
        const found = rows().filter((r) => matches(table, r, where)).map((r) => project(table, r, select));
        return take ? found.slice(0, Math.abs(take)) : found;
      },
      findFirst: async ({ where, select }: Row = {}) => {
        const r = rows().find((x) => matches(table, x, where));
        return r ? project(table, r, select) : null;
      },
      findUnique: async ({ where, select }: Row) => {
        const r = rows().find((x) => matches(table, x, where));
        return r ? project(table, r, select) : null;
      },
      count: async ({ where }: Row = {}) => rows().filter((r) => matches(table, r, where)).length,
      create: async ({ data, select }: Row) => project(table, create(data), select),
      createMany: async ({ data }: Row) => {
        (data as Row[]).forEach(create);
        return { count: data.length };
      },
      update: async ({ where, data, select }: Row) => {
        const r = rows().find((x) => matches(table, x, where));
        if (!r) throw Object.assign(new Error("not found"), { code: "P2025" });
        Object.assign(r, data);
        return project(table, r, select);
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = rows().filter((r) => matches(table, r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
      deleteMany: async ({ where }: Row = {}) => {
        const keep = rows().filter((r) => !matches(table, r, where));
        const count = rows().length - keep.length;
        db[table].splice(0, db[table].length, ...keep);
        return { count };
      },
      upsert: async ({ where, create: createData, update, select }: Row) => {
        const r = rows().find((x) => matches(table, x, where));
        if (r) {
          Object.assign(r, update);
          return project(table, r, select);
        }
        return project(table, create(createData), select);
      },
    };
  };

  const p = prisma as Record<string, Record<string, unknown>>;
  Object.assign(p.user, delegate("users"));
  Object.assign(p.follow, delegate("follows"));
  Object.assign(p.watchlistItem, delegate("watchlistItems", () => ({ updatedAt: new Date(), userRating: null })));
  Object.assign(p.favorite, delegate("favorites"));
  Object.assign(p.tasteProfile, delegate("tasteProfiles"));
  Object.assign(p.titleSuggestion, delegate("suggestions", () => ({ status: "pending", note: null, respondedAt: null })));
  Object.assign(p.notification, delegate("notifications", () => ({ readAt: null, tmdbId: null, mediaType: null, suggestionId: null })));
  Object.assign(p.activity, delegate("activities"));
  Object.assign(p.activityReaction, delegate("reactions"));
}
