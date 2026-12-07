import { dismiss, useToasts } from "@/hooks/use-toast";

export function Toaster() {
  const toasts = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <button
          key={t.id}
          type="button"
          role={t.variant ? "alert" : "status"}
          onClick={() => dismiss(t.id)}
          className={`pointer-events-auto rounded-md border p-3 text-left text-sm shadow-lg ${
            t.variant ? "border-destructive bg-destructive text-destructive-foreground" : "bg-background text-foreground"
          }`}
        >
          {t.title && <div className="font-medium">{t.title}</div>}
          {t.description && <div className="opacity-90">{t.description}</div>}
        </button>
      ))}
    </div>
  );
}
