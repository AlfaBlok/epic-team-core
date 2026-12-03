import { useEffect, useState } from "react";
import { useQuery } from "@/lib/data";
import { homeWorld } from "@/lib/identity";
import { knownDoor, knownWorld, worldId } from "@/lib/useSocial";
import { useWorkspaceClinic } from "@/components/clinicReceptionist";

/**
 * The owner's words (3 Dec): "I'm gonna install it on my thing, and I'm gonna have an account in it
 * that is just gonna be as a customer." In an EpicDesk Clinic workspace the page's head is EpicDesk's: Add to Home Screen
 * names the app EpicDesk, with EpicDesk's icon and manifest (start at /, where the session's workspace opens). Every other
 * workspace keeps EpicTeam's head exactly as index.html has it.
 */
export const DESK_HEAD = {
  title: "EpicDesk",
  manifest: "/manifest-desk.webmanifest",
  touch: "/apple-touch-icon-desk.png",
  icon: "/icon-desk-192.png",
} as const;

/** sets EpicDesk's head on the document; returns the undo (puts every changed value back). */
export function applyDeskHead(doc: Document = document): () => void {
  const undo: (() => void)[] = [];
  const setAttr = (el: Element | null, attr: string, value: string) => {
    if (!el) return;
    const was = el.getAttribute(attr);
    el.setAttribute(attr, value);
    undo.push(() => (was === null ? el.removeAttribute(attr) : el.setAttribute(attr, was)));
  };
  setAttr(doc.querySelector('link[rel="manifest"]'), "href", DESK_HEAD.manifest);
  setAttr(doc.querySelector('meta[name="apple-mobile-web-app-title"]'), "content", DESK_HEAD.title);
  doc.querySelectorAll('link[rel="apple-touch-icon"]').forEach((l) => setAttr(l, "href", DESK_HEAD.touch));
  doc.querySelectorAll('link[rel="icon"]').forEach((l) => {
    setAttr(l, "href", DESK_HEAD.icon);
    setAttr(l, "type", "image/png");
  });
  const title = doc.title;
  doc.title = DESK_HEAD.title;
  undo.push(() => (doc.title = title));
  return () => undo.reverse().forEach((u) => u());
}

/** EpicDesk's app address, cloud.epicdesk.app (server auth/gate.ts deskHosts). */
export const onDeskHost = (host: string = typeof location === "undefined" ? "" : location.hostname): boolean =>
  /(^|\.)epicdesk\.app$/.test(host.toLowerCase());

/** mounted once in the app: EpicDesk's head while the caller's customer workspace is a clinic. */
export function DeskAppHead() {
  const [known] = useState(knownWorld);
  const world = useQuery(() => worldId(), []);
  const w = world.data ?? known;
  const customer = !!w && w !== homeWorld() && !knownDoor() ? w : false;
  const { data: clinic } = useWorkspaceClinic(customer);
  // EpicDesk's own app address is EpicDesk whatever the workspace; the server already sent its head.
  const desk = !!clinic || onDeskHost();
  useEffect(() => (desk ? applyDeskHead() : undefined), [desk]);
  return null;
}
