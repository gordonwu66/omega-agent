"use client";

import { useState, type FormEvent } from "react";
import { PlusIcon, RotateCwIcon } from "lucide-react";
import { createWorkflow } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const WORKFLOW_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function WorkflowToolbar({
  loading,
  onRefresh,
  onCreated,
}: {
  loading: boolean;
  onRefresh: () => void;
  onCreated: () => void;
}) {
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function submitNew(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!WORKFLOW_NAME_RE.test(name)) {
      setNewError("Use lowercase letters, digits and dashes (max 63 chars).");
      return;
    }
    setCreating(true);
    setNewError(null);
    try {
      await createWorkflow(name);
      setNewOpen(false);
      setNewName("");
      onCreated();
    } catch (err) {
      setNewError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={loading} onClick={onRefresh}>
        <RotateCwIcon className={loading ? "animate-spin" : undefined} />
        Refresh
      </Button>

      <Button size="sm" onClick={() => setNewOpen(true)}>
        <PlusIcon />
        New workflow
      </Button>

      <Dialog
        open={newOpen}
        onOpenChange={(open) => {
          setNewOpen(open);
          if (!open) {
            setNewError(null);
            setNewName("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New workflow</DialogTitle>
            <DialogDescription>
              Creates a git-backed workflow directory with a scaffolded workflow.js.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void submitNew(e)} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-workflow-name" className="text-xs">
                Name
              </Label>
              <Input
                id="new-workflow-name"
                value={newName}
                placeholder="ticket-to-review"
                autoFocus
                onChange={(e) => setNewName(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Lowercase letters, digits and dashes.</p>
            </div>
            {newError ? <p className="text-xs text-destructive">{newError}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setNewOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={creating || !newName.trim()}>
                {creating ? "Creating…" : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
