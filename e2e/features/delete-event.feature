@smoke
Feature: Delete an event you manage

  Tick an event on Business → Events, then delete it. It leaves the list
  and nobody is emailed. The selection bar stays the same height.

  Scenario: Delete a selected event
    Given I manage one upcoming event
    When I open Events
    Then the bar says "0 selected"
    When I select the event "Friday Social"
    Then the bar says "1 selected" and stays the same height
    When I click "Delete selected"
    Then I am told the event is removed and nobody is emailed
    When I click "Yes, delete it"
    Then "Friday Social" is gone from the list
