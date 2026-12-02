# Every place a service can run, with regions sorted nearest London first.
data "infrawrench_hosting_placements" "all" {
  location = "london"
}

output "placements" {
  value = [for p in data.infrawrench_hosting_placements.all.placements : p.label]
}
