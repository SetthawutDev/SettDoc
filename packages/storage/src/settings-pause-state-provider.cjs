/*
 * Purpose: Projects saved pause choices into scheduler inputs without conflating pause with cancellation.
 * Used by:
 *   - tests/engine/settings-project-registry.test.cjs
 */
const { SettingsRepositoryError } = require("./settings-repository.cjs");

class SettingsPauseStateProvider {
  constructor(settingsRepository) {
    if (typeof settingsRepository?.load !== "function"
      || typeof settingsRepository?.getProject !== "function"
      || typeof settingsRepository?.setGlobalPause !== "function"
      || typeof settingsRepository?.setProjectPause !== "function") {
      throw new TypeError("A SettingsRepository is required.");
    }
    this.settingsRepository = settingsRepository;
  }

  async getGlobalAutomaticPaused() {
    return (await this.settingsRepository.load()).globallyPaused;
  }

  async getProjectAutomaticPaused(rootPageId) {
    const project = await this.settingsRepository.getProject(rootPageId);
    if (!project) {
      throw new SettingsRepositoryError("PROJECT_NOT_FOUND", "The project is not registered.", {
        operation: "get_project_pause",
        field: "rootPageId",
        projectId: rootPageId,
      });
    }
    return project.paused;
  }

  async setGlobalAutomaticPaused(paused) {
    await this.settingsRepository.setGlobalPause(paused);
  }

  async setProjectAutomaticPaused(rootPageId, paused) {
    await this.settingsRepository.setProjectPause(rootPageId, paused);
  }
}

module.exports = { SettingsPauseStateProvider };
