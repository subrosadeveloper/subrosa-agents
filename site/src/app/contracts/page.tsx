import type { Metadata } from "next";

import { CONTRACTS_CHAIN, readDeployment } from "@/lib/contracts";
import { generateMetadata } from "@/utils/seo/generate-page-metadata";
import { PageShell } from "@/views/page-shell";

export const dynamic = "force-static";

export const metadata: Metadata = generateMetadata({
  title: "Contracts",
  description: "Subrosa's contract addresses on Elysium, each with its explorer page and Sourcify record.",
  url: "/contracts/",
});

const link = "text-ink underline underline-offset-4";

export default function ContractsPage() {
  const contracts = readDeployment();
  return (
    <PageShell
      label="Contracts"
      icon="/assets/newsletter/icon-monthly-note.svg"
      title="Contracts"
      lead={`Every Subrosa contract on ${CONTRACTS_CHAIN.name} (chain ID ${CONTRACTS_CHAIN.id}), with its explorer page and its Sourcify record. This page is built from the deploy record in the source repository.`}
    >
      {contracts === null || contracts.length === 0 ? (
        <div className="border-t dashes-x dash-line-dashed pt-8">
          <h2 className="text-h3 text-ink to-laptop:text-h3-md">Not deployed yet</h2>
          <p className="pt-4 text-body-m text-muted">
            Subrosa&apos;s contracts are not deployed to {CONTRACTS_CHAIN.name} yet. Each address appears here after the
            deploy, with a link to the explorer and to its Sourcify record. Until then there is no Subrosa contract to
            send funds to.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto border-t dashes-x dash-line-dashed pt-8">
          <table className="w-full text-left text-body-m">
            <thead className="text-ink">
              <tr>
                <th className="pb-3 pr-6 font-normal">Contract</th>
                <th className="pb-3 pr-6 font-normal">Address</th>
                <th className="pb-3 font-normal">Links</th>
              </tr>
            </thead>
            <tbody className="text-muted">
              {contracts.map((c) => (
                <tr key={c.name} className="align-top">
                  <td className="py-2 pr-6 text-ink">{c.name}</td>
                  <td className="py-2 pr-6">
                    <code className="rounded bg-surface px-1 text-[0.9em] break-all">{c.address}</code>
                  </td>
                  <td className="py-2 whitespace-nowrap">
                    <a className={link} href={c.explorerUrl} rel="noopener noreferrer" target="_blank">Explorer</a>
                    {" · "}
                    <a className={link} href={c.sourcifyUrl} rel="noopener noreferrer" target="_blank">Sourcify</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PageShell>
  );
}
