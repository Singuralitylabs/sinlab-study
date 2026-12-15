import { DemoBanner } from "./components/DemoBanner";
import { DemoSideNav } from "./components/DemoSideNav";

export default function DemoLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <DemoBanner />
      <div className="sm:flex min-h-screen pt-10">
        <DemoSideNav />
        {/* min-w-0: as a flex item, main would otherwise grow to fit the longest code line and
            scroll the whole page sideways instead of the code block. */}
        <main className="min-w-0 flex-1 sm:ml-64 p-6 pt-14 sm:pt-6">{children}</main>
      </div>
    </div>
  );
}
