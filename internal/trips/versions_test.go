package trips

import "testing"

func TestSizeOf(t *testing.T) {
	day := `{"Routes":[{"TotalDriveDistanceMeters":1000,"Waypoints":[{"WaypointType":"ORIGIN"},{"WaypointType":"OTHER"},{"WaypointType":"waypoint"},{"WaypointType":"CHARGER"},{"WaypointType":"DESTINATION"}]}]}`
	for in, want := range map[string]*PlanSize{
		"": nil, "null": nil, `{}`: nil, `{"Routes":[]}`: nil, `"x"`: nil,
		day: {1000, 1},
		`{"kind":"multiday","days":[{"plan":` + day + `},{"plan":` + day + `}]}`:   {2000, 2},
		`{"kind":"multiday","days":[{"plan":` + day + `},{"plan":{"Routes":[]}}]}`: nil,
	} {
		got := sizeOf([]byte(in))
		if (got == nil) != (want == nil) || (got != nil && *got != *want) {
			t.Errorf("sizeOf(%s) = %v, want %v", in, got, want)
		}
	}
}
