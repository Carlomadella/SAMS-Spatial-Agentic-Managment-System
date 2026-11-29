import { useStore } from "../store/useStore";
import { ActivityBar } from "./ActivityBar";
import { LeftPanel } from "./LeftPanel";
import { MobileDrawer } from "./MobileBar";

/**
 * Colonna di icone + pannello sinistro. Sul computer la colonna resta sempre visibile e il
 * pannello si apre accanto. Sul telefono (collaudo 21/11, 6.5) la colonna non occupa lo
 * schermo, perché c'è già la barra in basso: compare dentro il pannello a scorrimento,
 * così le quattro viste restano raggiungibili.
 */
export function LeftArea({ isMobile }: { isMobile: boolean }) {
  const leftOpen = useStore((s) => s.leftOpen);
  const setLeftOpen = useStore((s) => s.setLeftOpen);
  if (isMobile) {
    if (!leftOpen) return null;
    return (
      <MobileDrawer side="left" onClose={() => setLeftOpen(false)}>
        <ActivityBar />
        <LeftPanel />
      </MobileDrawer>
    );
  }
  return (
    <>
      <ActivityBar />
      {leftOpen && <LeftPanel />}
    </>
  );
}
