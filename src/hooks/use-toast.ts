import { useSyncExternalStore } from "react";

export interface ToastItem {
  id: number;
  title?: string;
  description?: string;
  variant?: "destructive";
}

let items: ToastItem[] = [];
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function dismiss(id: number) {
  items = items.filter((i) => i.id !== id);
  emit();
}

export function toast(t: Omit<ToastItem, "id">) {
  const id = ++seq;
  items = [...items.slice(-2), { ...t, id }];
  emit();
  setTimeout(() => dismiss(id), 4000);
}

export const useToasts = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => items,
  );
