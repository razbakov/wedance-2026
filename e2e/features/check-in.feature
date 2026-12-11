@smoke
Feature: Check-in on an event you manage

  The event editor does not walk setup steps, and the header has no Door
  button. Who's coming is on Check-in, and that card opens the door list.

  Scenario: Who's coming is on Check-in
    Given I manage the published event "Friday Social"
    When I open that event in Business
    Then the editor has no setup steps
    And the header has no Door button
    When I open Check-in
    Then I see who's coming
    And I can open the door list
