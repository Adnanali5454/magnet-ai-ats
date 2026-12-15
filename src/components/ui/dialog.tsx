import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

export const DialogOverlay = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

/** Centered dialog (default) or a side sheet: left for phone navigation, right for Ask Magnet. */
export const DialogContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<typeof DialogPrimitive.Content> & {
    side?: "center" | "left" | "right";
    hideClose?: boolean;
  }
>(({ className, children, side = "center", hideClose, ...props }, ref) => (
  <DialogPrimitive.Portal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed z-50 border bg-popover text-popover-foreground shadow-2xl outline-none data-[state=open]:animate-in",
        side === "center" &&
          "left-1/2 top-[8vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 rounded-2xl p-5 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:top-[14vh]",
        side === "left" &&
          "inset-y-0 left-0 w-72 max-w-[85vw] border-y-0 border-l-0 data-[state=open]:slide-in-from-left",
        side === "right" &&
          "inset-y-0 right-0 w-[26rem] max-w-full border-y-0 border-r-0 data-[state=open]:slide-in-from-right",
        className,
      )}
      {...props}
    >
      {children}
      {!hideClose && (
        <DialogPrimitive.Close
          className="absolute right-3 top-3 rounded-md p-1 text-muted-foreground hover:bg-accent"
          aria-label="Close"
        >
          <X className="size-4" />
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
));
DialogContent.displayName = "DialogContent";
