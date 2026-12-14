import { useEffect, useState } from "react";
import type { AssignableDeviceSummary, CustomDeviceGroup } from "../utils/deviceGroups";
import { Folder, FolderPlus, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function DeviceGroupManagerModal({
  open,
  onClose,
  t,
  groups,
  devices,
  isDeviceInGroup,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onToggleDeviceInGroup,
}: {
  open: boolean;
  onClose: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  groups: CustomDeviceGroup[];
  devices: AssignableDeviceSummary[];
  isDeviceInGroup: (deviceId: string, groupId: string) => boolean;
  onCreateGroup: (name: string) => CustomDeviceGroup | null;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onToggleDeviceInGroup: (deviceId: string, groupId: string) => void;
}) {
  const [newName, setNewName] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  useEffect(() => {
    if (!open) return;
    if (groups.length > 0 && (!selectedGroupId || !groups.some((g) => g.id === selectedGroupId))) {
      setSelectedGroupId(groups[0].id);
    } else if (groups.length === 0) {
      setSelectedGroupId(null);
    }
  }, [open, groups, selectedGroupId]);

  if (!open) return null;

  const activeGroup = groups.find((g) => g.id === selectedGroupId) ?? groups[0] ?? null;

  const handleAdd = () => {
    const created = onCreateGroup(newName);
    if (created) {
      setNewName("");
      setSelectedGroupId(created.id);
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent showCloseButton={false} className="ku-group-editor">
        <header className="flex min-w-0 items-center justify-between gap-2">
          <DialogTitle>{t("mobile.groupModalTitle")}</DialogTitle>
          <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0"
            aria-label={t("desk.close")} onClick={onClose}><X /></Button>
        </header>
        <DialogDescription className="sr-only">{t("mobile.groupAssignLabel")}</DialogDescription>
        <div className="flex min-w-0 items-center gap-2">
          <Input className="h-10 min-w-0 flex-1" value={newName}
            onChange={e => setNewName(e.target.value)}
            aria-label={t("mobile.groupNewPlaceholder")}
            placeholder={t("desk.groupName")}
            onKeyDown={e => {
              if (e.key === "Enter" && newName.trim()) {
                e.preventDefault();
                handleAdd();
              }
            }}
          />
          <Button type="button" className="h-10" disabled={!newName.trim()} onClick={handleAdd}>
            <FolderPlus />{t("mobile.groupCreateBtn")}
          </Button>
        </div>
        <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto p-1">
          {groups.length === 0 ? (
            <div className="grid justify-items-center gap-3 rounded-lg border border-dashed p-6 text-center text-sm leading-6 text-muted-foreground">
              <Folder className="size-6" />{t("mobile.groupEmptyHint")}
            </div>
          ) : (
            <>
              <div className="grid min-w-0 gap-1">
                {groups.map(grp => {
                  const selected = activeGroup?.id === grp.id;
                  const editing = editingGroupId === grp.id;
                  const saveName = () => {
                    if (editingName.trim()) onRenameGroup(grp.id, editingName);
                    setEditingGroupId(null);
                  };
                  return (
                    <div key={grp.id} data-active={selected}
                      className="flex min-w-0 items-center gap-1 rounded-lg p-1 data-[active=true]:bg-muted">
                      {editing ? (
                        <>
                          <Input autoFocus value={editingName} className="h-10 min-w-0 flex-1"
                            aria-label={t("mobile.groupRenameBtn")} onChange={e => setEditingName(e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter" && editingName.trim()) saveName(); }}
                          />
                          <Button type="button" className="h-10" onClick={saveName}>{t("mobile.groupSaveBtn")}</Button>
                        </>
                      ) : (
                        <>
                          <Button type="button" variant="ghost" aria-pressed={selected}
                            className="h-10 min-w-0 flex-1 justify-start" title={grp.name}
                            onClick={() => setSelectedGroupId(grp.id)}>
                            <Folder /><span className="truncate">{grp.name}</span>
                          </Button>
                          <Button type="button" variant="ghost" className="h-10 px-2"
                            aria-label={t("mobile.groupRenameBtn") + " " + grp.name}
                            onClick={() => { setEditingGroupId(grp.id); setEditingName(grp.name); }}>
                            <Pencil />{t("mobile.groupRenameBtn")}
                          </Button>
                        </>
                      )}
                      <Button type="button" size="icon" variant="ghost" className="size-10 shrink-0 text-destructive hover:text-destructive"
                        aria-label={t("mobile.groupDeleteBtn") + " " + grp.name}
                        title={t("mobile.groupDeleteBtn")} onClick={() => onDeleteGroup(grp.id)}><Trash2 /></Button>
                    </div>
                  );
                })}
              </div>
              {activeGroup && (
                <fieldset className="grid min-w-0 gap-2 border-t pt-3">
                  <legend className="float-left w-full text-sm font-medium [overflow-wrap:anywhere]">
                    {t("mobile.groupAssignDevicesTitle", { name: activeGroup.name })}
                  </legend>
                  {devices.length === 0
                    ? <p className="text-sm text-muted-foreground">{t("mobile.groupNoDevicesHint")}</p>
                    : <div className="grid divide-y">
                        {devices.map(dev => (
                          <label key={dev.id} className="flex min-h-12 min-w-0 cursor-pointer items-center gap-3 px-2 py-2 hover:bg-muted/60">
                            <Checkbox checked={isDeviceInGroup(dev.id, activeGroup.id)}
                              onCheckedChange={() => onToggleDeviceInGroup(dev.id, activeGroup.id)} />
                            <span className="grid min-w-0 flex-1 gap-0.5">
                              <span className="truncate text-sm font-medium" title={dev.name}>{dev.name}</span>
                              {dev.subtitle && <span className="truncate text-xs text-muted-foreground" title={dev.subtitle}>{dev.subtitle}</span>}
                            </span>
                          </label>
                        ))}
                      </div>}
                </fieldset>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
