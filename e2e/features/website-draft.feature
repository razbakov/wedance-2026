@smoke
Feature: A saved website stays a draft until you publish

  Saving the website does not replace what visitors see. History shows that
  save as a draft, and Publish is what makes it live.

  Scenario: Publish a saved website draft
    Given I own a page whose website is a draft
    When I open Website
    Then I see the website is a draft
    When I click History
    Then I see the newest version is a draft
    When I click Edit website
    And I click Publish
    Then I see the website is live
