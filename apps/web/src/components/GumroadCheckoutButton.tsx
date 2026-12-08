import { useEffect } from "react";
import { Button } from "./ui";
import { gumroadCheckoutUrl, initGumroad } from "../lib/gumroad";

interface Props {
  /** Gumroad permalink (full URL) for this sale type. */
  productUrl: string;
  amountMinor: number;
  reference: string;
  email?: string | null;
  userId?: string | null;
  workspaceId?: string | null;
  label?: string;
  className?: string;
}

/**
 * Reusable Gumroad overlay link: a plain <a> stays keyboard-accessible and
 * works if the widget script is blocked; when Gumroad loads it upgrades to an
 * in-page overlay. Re-scans on every URL change (like sehatset).
 */
export function GumroadCheckoutButton({
  productUrl,
  amountMinor,
  reference,
  email,
  userId,
  workspaceId,
  label = "Pay with Gumroad",
  className,
}: Props) {
  const href = gumroadCheckoutUrl({ productUrl, amountMinor, reference, email, userId, workspaceId });

  useEffect(() => {
    initGumroad();
    window.Gumroad?.init?.();
  }, [href]);

  if (!productUrl) return null;

  return (
    <a
      href={href}
      data-gumroad-single-product="true"
      className={`inline-flex items-center justify-center rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 ${className ?? ""}`}
      rel="noreferrer"
    >
      {label}
    </a>
  );
}

export default GumroadCheckoutButton;
