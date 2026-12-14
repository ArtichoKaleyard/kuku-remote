import { useEffect, useRef, useState, type RefObject } from "react";
import { Bell, Check, CheckCheck, ChevronDown, CloudOff, ExternalLink, LoaderCircle, Pin, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { remoteApi } from "../api/remote";
import { getAnnouncementContent } from "../utils/announcement";
import type { useOfficialAnnouncementsState } from "./UpdateAndAnnouncementCenter";

type T = (key: string, params?: Record<string, string | number>) => string;
type Notices = ReturnType<typeof useOfficialAnnouncementsState>;
type TriggerRef = RefObject<HTMLButtonElement | null>;

export function AnnouncementsButton({ t, mobile, unread, onOpen, triggerRef }: {
  t: T; mobile: boolean; unread: number; onOpen: () => void; triggerRef: TriggerRef;
}) {
  const label = t("proHome.menuAnnouncements");
  const button = (
    <Button type="button" ref={triggerRef} variant="ghost" size={mobile ? "icon" : "icon-sm"}
      className={mobile ? "ku-mobile-action relative size-10" : "relative"} aria-haspopup="dialog"
      aria-label={label} aria-description={unread ? t("proHome.annUnreadCount", { count: unread }) : undefined}
      onClick={onOpen}>
      <Bell aria-hidden="true" />
      {unread > 0 && <span aria-hidden="true"
        className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-destructive ring-2 ring-background" />}
    </Button>
  );
  return mobile ? button : (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function AnnouncementsDialog({ open, onOpenChange, triggerRef, state, language, t }: {
  open: boolean; onOpenChange: (open: boolean) => void; triggerRef: TriggerRef;
  state: Notices; language: string; t: T;
}) {
  const { items, loading, failed, refresh, unreadCount, markAllRead } = state;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const unreadText = unreadCount ? t("proHome.annUnreadCount", { count: unreadCount }) : t("proHome.annAllRead");

  useEffect(() => {
    if (open) void refresh(false);
  }, [open, refresh]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ku-announcements" showCloseButton={false}
        onOpenAutoFocus={event => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          triggerRef.current?.focus({ preventScroll: true });
        }}>
        <header className="flex shrink-0 items-center gap-1 border-b py-3 pr-3 pl-5">
          <DialogTitle ref={titleRef} tabIndex={-1} className="mr-auto min-w-0 text-base leading-6 font-semibold outline-none">
            {t("proHome.annCenterTitle")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {loading ? t("desk.loadingAnn") : failed ? t("proHome.annLoadError") :
              items.length ? unreadText : t("proHome.annCenterEmpty")}
          </DialogDescription>
          {!failed && (
            <Button type="button" variant="ghost" size="icon-sm" disabled={loading}
              aria-label={t("desk.refreshAnn")} title={t("desk.refreshAnn")} onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" className={loading ? "motion-safe:animate-spin" : undefined} />
            </Button>
          )}
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t("common.close")}>
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </header>

        <div className="kr-scroll min-h-0 overflow-y-auto overscroll-contain" aria-busy={loading}>
          {failed && (
            <div role="alert" className={`flex flex-wrap items-center justify-center gap-2 px-4 py-3 text-sm ${
              items.length ? "bg-muted/60" : "min-h-48 flex-col"
            }`}>
              <CloudOff aria-hidden="true" className={items.length ? "size-4" : "mb-1 size-6 text-muted-foreground"} />
              {t("proHome.annLoadError")}
              <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
                {t("proHome.annRetry")}
              </Button>
            </div>
          )}
          {items.length ? (
            <AnnouncementList state={state} language={language} t={t} />
          ) : !failed && (
            <Empty role="status" className="min-h-48 p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  {loading ? <LoaderCircle className="motion-safe:animate-spin" /> : <Bell />}
                </EmptyMedia>
                <EmptyTitle className="text-sm">{loading ? t("desk.loadingAnn") : t("proHome.annCenterEmpty")}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
        </div>

        {items.length > 0 && (
          <footer className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-1 border-t py-2.5 pr-3 pl-5">
            <span role="status" className="text-xs text-muted-foreground">{unreadText}</span>
            {unreadCount > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={markAllRead}>
                <CheckCheck aria-hidden="true" />{t("proHome.annMarkAllRead")}
              </Button>
            )}
          </footer>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AnnouncementList({ state, language, t }: { state: Notices; language: string; t: T }) {
  const { items, readIds, markRead } = state;
  // Expanding (including the initial preview) never acknowledges a notice.
  const [expanded, setExpanded] = useState<string | null>(items[0].id);
  return (
    <ul className="divide-y px-2">
      {items.map(item => {
        const { title, body, date, posterUrl, webUrl } = getAnnouncementContent(item, language);
        const isRead = readIds.has(item.id);
        const open = expanded === item.id;
        const visit = () => void remoteApi.openExternalUrl(webUrl);
        return (
          <Collapsible asChild key={item.id} open={open} onOpenChange={next => setExpanded(next ? item.id : null)}>
            <li className="py-1">
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost"
                  className="h-auto w-full items-start justify-start gap-2.5 px-3 py-3 text-left whitespace-normal">
                  <span aria-hidden="true" className={`mt-[7px] size-1.5 shrink-0 rounded-full ${isRead ? "" : "bg-destructive"}`} />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className={isRead ? "font-medium" : "font-semibold"}>
                      <span className="sr-only">{t(isRead ? "proHome.annMarkedRead" : "proHome.annUnreadTag")} </span>
                      {title || t("proHome.annCenterTitle")}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 text-xs font-normal text-muted-foreground">
                      {item.pinned && <span className="inline-flex items-center gap-1 text-foreground">
                        <Pin aria-hidden="true" className="size-3" />{t("proHome.annPinnedTag")}
                      </span>}
                      {date}
                    </span>
                  </span>
                  <ChevronDown aria-hidden="true" className={`mt-0.5 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid min-w-0 gap-3 pr-3 pb-3 pl-7">
                  {posterUrl && (
                    <AnnouncementPoster key={posterUrl} src={posterUrl} title={title} t={t}
                      onVisit={webUrl ? visit : undefined} />
                  )}
                  {body && <p className="text-sm leading-6 text-pretty whitespace-pre-wrap text-foreground/85 select-text">{body}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-2 empty:hidden">
                    {webUrl && (
                      <Button type="button" variant="link" size="sm" className="px-0" onClick={visit}>
                        {t("proHome.annOpenWebBtn")}<ExternalLink aria-hidden="true" className="size-3.5" />
                      </Button>
                    )}
                    {!isRead && (
                      <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => markRead(item.id)}>
                        <Check aria-hidden="true" />{t("proHome.annMarkRead")}
                      </Button>
                    )}
                  </div>
                </div>
              </CollapsibleContent>
            </li>
          </Collapsible>
        );
      })}
    </ul>
  );
}

function AnnouncementPoster({ src, title, onVisit, t }: { src: string; title: string; onVisit?: () => void; t: T }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="text-xs text-muted-foreground">{t("proHome.annPosterUnavailable")}</span>;
  const image = <img className="max-h-60 max-w-full rounded-lg object-contain" src={src} alt={title}
    referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  return onVisit ? (
    <Button type="button" variant="ghost" className="h-auto w-full p-0" aria-label={t("proHome.annOpenWebBtn")} onClick={onVisit}>
      {image}
    </Button>
  ) : image;
}
