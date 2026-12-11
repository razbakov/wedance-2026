@smoke
Feature: List a missing event

  A dancer can put a night on a city page without running the organiser.

  Background:
    Given the test environment is safe to write

  Scenario: A dancer lists a night from the city page
    Given I am on the home page
    When I click "Sign in" in the header
    And I click the "Join" tab in the modal
    And I fill in "Name" with "Ada Lister"
    And I fill in "Email" with a unique test email
    And I fill in "Password" with "SmokeyPass88!"
    And I click "Create account"
    Then I should be signed in
    When I open the "listtown" city page
    And I add a missing event "Cumbinacion" at "La Casita"
    Then the night is listed and shows "Added by Ada"
