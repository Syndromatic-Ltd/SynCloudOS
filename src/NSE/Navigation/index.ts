/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

export * from "./navigationTypes";
export * from "./TabBarController";
export * from "./NSETabViewController";
export * from "./NSENavigationStackController";
export { createNSETabSelectionRestoration } from "./navigationRestoration";
export type { NSENavigationRestorationDescriptor } from "./navigationRestoration";
export * from "./TabBar";
export * from "./NSENavigationDestinationHost";
export * from "./NSEHierarchyStack";
export * from "./NSEApplicationNavigationChrome";
export * from "./NSETabView";
export {
  nseNavigationPaneAttributes,
  nseNavigationTransitionAttributes,
  nseNavigationTransitionSpecs,
  useNSENavigationTransition,
  useNSENavigationTransitionAnimation,
} from "./nseNavigationTransition";
export type {
  NSENavigationTransition,
  NSENavigationTransitionDirection,
  NSENavigationTransitionSpecOptions,
  NSENavigationTransitionSpecs,
} from "./nseNavigationTransition";
export type { TabStripPresentation, TabStyle } from "./tabStrip";
import "./SourceList/nse-sourcelist.css";
import "./SourceList/nse-source-list-scene.css";
import "./nse-navigation.css";

export * from "./bookRegions";
