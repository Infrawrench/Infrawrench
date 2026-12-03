import { createFileRoute } from "@tanstack/react-router";
import { CryptographyPage } from "../../../features/cryptography/CryptographyPage";

export const Route = createFileRoute("/$owner/$repo/cryptography")({
  component: CryptographyPage,
});
