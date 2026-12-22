### Fixed
- **The code index leaves out libraries and build output in every folder** (#780). `node_modules`, `dist`, `.next`, `coverage` and virtual environments were skipped only at the top of a project, so a project with packages had their libraries indexed as its own code.
