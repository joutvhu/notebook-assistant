import fs from "node:fs";
import path from "node:path";
import { getNotebooksStorePath } from "../config/paths.js";
import { withFileLock } from "../transport/lock.js";

export interface LocalNotebookRecord {
  notebookId: string;
  alias?: string;
  title?: string;
  lastConversationId?: string;
  queryCount: number;
  createdAt: string;
  updatedAt: string;
}

interface NotebooksFile {
  v: 1;
  notebooks: Record<string, LocalNotebookRecord>;
}

export class LocalNotebookStore {
  constructor(
    private readonly filePath = getNotebooksStorePath(),
    private readonly lockName = "notebooks-store",
  ) {}

  private readRaw(): NotebooksFile {
    if (!fs.existsSync(this.filePath)) {
      return { v: 1, notebooks: {} };
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.filePath, "utf8"),
      ) as NotebooksFile;
      if (parsed && parsed.notebooks && typeof parsed.notebooks === "object") {
        return parsed;
      }
    } catch {
      // fall through to empty
    }
    return { v: 1, notebooks: {} };
  }

  private writeRaw(data: NotebooksFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  list(): LocalNotebookRecord[] {
    const raw = this.readRaw();
    return Object.values(raw.notebooks).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  get(idOrAlias: string): LocalNotebookRecord | undefined {
    const raw = this.readRaw();
    if (raw.notebooks[idOrAlias]) return raw.notebooks[idOrAlias];
    return Object.values(raw.notebooks).find(
      (n) => n.alias && n.alias.toLowerCase() === idOrAlias.toLowerCase(),
    );
  }

  resolveNotebookId(idOrAlias: string): string {
    const local = this.get(idOrAlias);
    return local ? local.notebookId : idOrAlias;
  }

  async upsert(input: {
    notebookId: string;
    alias?: string;
    title?: string;
    lastConversationId?: string | null;
    incrementQuery?: boolean;
  }): Promise<LocalNotebookRecord> {
    return withFileLock(this.lockName, async () => {
      const data = this.readRaw();
      const now = new Date().toISOString();
      const existing = data.notebooks[input.notebookId];

      if (input.alias) {
        for (const rec of Object.values(data.notebooks)) {
          if (
            rec.notebookId !== input.notebookId &&
            rec.alias?.toLowerCase() === input.alias.toLowerCase()
          ) {
            delete rec.alias;
          }
        }
      }

      const resolvedConversationId =
        input.lastConversationId === null
          ? undefined
          : (input.lastConversationId ?? existing?.lastConversationId);

      const next: LocalNotebookRecord = {
        notebookId: input.notebookId,
        alias: input.alias ?? existing?.alias,
        title: input.title ?? existing?.title,
        ...(resolvedConversationId
          ? { lastConversationId: resolvedConversationId }
          : {}),
        queryCount:
          (existing?.queryCount ?? 0) + (input.incrementQuery ? 1 : 0),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      data.notebooks[input.notebookId] = next;
      this.writeRaw(data);
      return next;
    });
  }

  async remove(notebookId: string): Promise<boolean> {
    return withFileLock(this.lockName, async () => {
      const data = this.readRaw();
      if (!data.notebooks[notebookId]) return false;
      delete data.notebooks[notebookId];
      this.writeRaw(data);
      return true;
    });
  }
}
