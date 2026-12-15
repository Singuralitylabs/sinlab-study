import { CodeXml, FileText, Layers, ListFilter } from "lucide-react";
import { MANAGE_PLAYGROUND_TEMPLATES_PATH } from "@/app/constants/playground";
import {
  MANAGE_CONTENTS_BULK_PATH,
  MANAGE_CONTENTS_TREE_PATH,
  MANAGE_PHASES_BULK_PATH,
} from "@/app/lib/manage-contents-paths";
import { ManageGroupNav } from "../components/ManageGroupNav";

const CONTENT_NAV_ITEMS = [
  {
    title: "構成ツリー",
    href: MANAGE_CONTENTS_TREE_PATH,
    icon: <FileText className="h-4 w-4" />,
  },
  {
    title: "コンテンツ一括操作",
    href: MANAGE_CONTENTS_BULK_PATH,
    icon: <ListFilter className="h-4 w-4" />,
  },
  {
    title: "フェーズ一括操作",
    href: MANAGE_PHASES_BULK_PATH,
    icon: <Layers className="h-4 w-4" />,
  },
  {
    title: "コードを試す ひな形",
    href: MANAGE_PLAYGROUND_TEMPLATES_PATH,
    icon: <CodeXml className="h-4 w-4" />,
  },
];

export default function ManageContentGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <div>
      <ManageGroupNav items={CONTENT_NAV_ITEMS} />
      {children}
    </div>
  );
}
