"use client";
/**
 * WorkspaceRouter — every workspace is a view of the same engine and the
 * same shared state model. Selecting a channel anywhere selects it
 * everywhere.
 */
import { useConsole } from "@/store/consoleStore";
import OverviewWorkspace from "@/components/workspaces/OverviewWorkspace";
import ConsoleWorkspace from "@/components/workspaces/ConsoleWorkspace";
import ChannelWorkspace from "@/components/workspaces/ChannelWorkspace";
import GeqWorkspace from "@/components/workspaces/GeqWorkspace";
import DynamicsWorkspace from "@/components/workspaces/DynamicsWorkspace";
import IntelligenceWorkspace from "@/components/workspaces/IntelligenceWorkspace";
import RestoreWorkspace from "@/components/workspaces/RestoreWorkspace";
import RoutingWorkspace from "@/components/workspaces/RoutingWorkspace";
import CrossoverWorkspace from "@/components/workspaces/CrossoverWorkspace";
import AnalyzerWorkspace from "@/components/workspaces/AnalyzerWorkspace";
import OutputsWorkspace from "@/components/workspaces/OutputsWorkspace";
import DevicesWorkspace from "@/components/workspaces/DevicesWorkspace";
import ObsWorkspace from "@/components/workspaces/ObsWorkspace";
import ScenesWorkspace from "@/components/workspaces/ScenesWorkspace";
import HardwareWorkspace from "@/components/workspaces/HardwareWorkspace";

export default function WorkspaceRouter() {
  const workspace = useConsole((s) => s.workspace);

  switch (workspace) {
    case "overview":
      return <OverviewWorkspace />;
    case "console":
      return <ConsoleWorkspace />;
    case "channel":
      return <ChannelWorkspace />;
    case "geq":
      return <GeqWorkspace />;
    case "dynamics":
      return <DynamicsWorkspace />;
    case "intelligence":
      return <IntelligenceWorkspace />;
    case "restore":
      return <RestoreWorkspace />;
    case "routing":
      return <RoutingWorkspace />;
    case "crossover":
      return <CrossoverWorkspace />;
    case "analyzer":
      return <AnalyzerWorkspace />;
    case "outputs":
      return <OutputsWorkspace />;
    case "devices":
      return <DevicesWorkspace />;
    case "obs":
      return <ObsWorkspace />;
    case "scenes":
      return <ScenesWorkspace />;
    case "hardware":
      return <HardwareWorkspace />;
    default:
      return <OverviewWorkspace />;
  }
}
